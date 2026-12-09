<?php

declare(strict_types=1);

namespace ManagerShared\VoiceCall;

use DomainException;
use PDO;
use Throwable;

final class Signaling
{
    public function __construct(
        private PDO $db,
        private int $userId,
        private ?int $tenantId
    ) {
    }

    public function dispatch(array $input): array
    {
        $action = $input['action'] ?? '';
        if ($action === 'ice') {
            return ['iceServers' => $this->iceServers()];
        }

        $client = hash('sha256', self::identifier($input['client'] ?? null));
        $rawId = $input['id'] ?? null;
        $id = $action === 'poll' && $rawId === null ? null : self::identifier($rawId);

        return match ($action) {
            'poll' => ['call' => $this->poll($id, $client, ($input['answerReceived'] ?? false) === true)],
            'invite' => ['call' => $this->invite($id, $client, $input)],
            'accept', 'decline', 'end' => $this->respond($id, $client, $action, $input),
            default => throw new DomainException('Ação de ligação inválida.', 422),
        };
    }

    private function invite(string $id, string $client, array $input): array
    {
        $channel = $input['channel'] ?? '';
        $chatId = filter_var($input['chatId'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        $offer = self::description($input['sdp'] ?? null);
        $chat = is_string($channel) && $chatId ? $this->conversation($channel, $chatId) : null;
        if (!$chat) {
            throw new DomainException('Conversa indisponível para ligação.', 404);
        }

        $callee = (int) $chat['peer_id'];
        $this->collectExpired();
        $this->db->beginTransaction();
        try {
            // Lock both users in a stable order so simultaneous invites sharing a caller or callee serialize.
            $this->query(
                'SELECT id FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE',
                [min($this->userId, $callee), max($this->userId, $callee)]
            )->fetchAll();

            $existing = $this->findCall($id);
            if ($existing && $existing['caller_client'] === $client && (int) $existing['caller_id'] === $this->userId
                && $this->canAccess($existing)) {
                $this->db->commit();
                return $this->present($existing, $client);
            }

            $busy = $this->query(
                "SELECT 1 FROM chat_audio_sessions
                 WHERE expires_at > NOW() AND state IN ('ringing', 'active')
                   AND (caller_id IN (?, ?) OR callee_id IN (?, ?))
                 LIMIT 1",
                [$this->userId, $callee, $this->userId, $callee]
            )->fetchColumn();
            if ($busy) {
                throw new DomainException('Um dos participantes já está em outra ligação.', 409);
            }

            $liveChat = $this->conversation($channel, $chatId);
            if (!$liveChat || $liveChat['peer_id'] !== $chat['peer_id'] || $liveChat['tenant_id'] !== $chat['tenant_id']) {
                throw new DomainException('Conversa indisponível para ligação.', 404);
            }

            $this->query(
                "INSERT INTO chat_audio_sessions
                    (id, channel, chat_id, tenant_id, caller_id, callee_id, caller_client, state, offer_sdp, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'ringing', ?, DATE_ADD(NOW(), INTERVAL 35 SECOND))",
                [$id, $channel, $chatId, $chat['tenant_id'], $this->userId, $callee, $client, $offer]
            );
            $call = $this->findCall($id);
            $this->db->commit();
            return $this->present($call, $client);
        } catch (Throwable $error) {
            $this->db->rollBack();
            throw $error;
        }
    }

    private function poll(?string $id, string $client, bool $answerReceived): ?array
    {
        if ($id === null) {
            if (random_int(1, 40) === 1) {
                $this->collectExpired();
            }

            $scope = $this->tenantId === null ? "AND channel = 'support'" : 'AND tenant_id = ?';
            $params = $this->tenantId === null ? [$this->userId] : [$this->userId, $this->tenantId];
            $incoming = $this->query(
                "SELECT * FROM chat_audio_sessions
                 WHERE callee_id = ? $scope AND state = 'ringing' AND expires_at > NOW()
                 ORDER BY expires_at DESC",
                $params
            )->fetchAll();
            foreach ($incoming as $call) {
                if ($this->canAccess($call)) {
                    return $this->present($call, $client);
                }
            }
            return null;
        }

        $call = $this->findCall($id);
        if (!$call || !$this->canAccess($call)) {
            return null;
        }
        if ($call['state'] === 'active') {
            $caller = (int) $call['caller_id'] === $this->userId;
            $side = $caller ? 'caller' : 'callee';
            $peer = $caller ? 'callee' : 'caller';
            if ($call[$side . '_client'] !== $client) {
                return null;
            }
            $this->query(
                "UPDATE chat_audio_sessions
                 SET {$side}_until = DATE_ADD(NOW(), INTERVAL 60 SECOND),
                     expires_at = LEAST(DATE_ADD(NOW(), INTERVAL 60 SECOND), {$peer}_until)
                 WHERE id = ? AND state = 'active' AND expires_at > NOW()
                   AND {$side}_until < DATE_ADD(NOW(), INTERVAL 50 SECOND)",
                [$id]
            );
            if ($caller && $answerReceived && $call['answer_sdp'] !== null) {
                $this->query("UPDATE chat_audio_sessions SET answer_sdp = NULL WHERE id = ? AND state = 'active'", [$id]);
                $call['answer_sdp'] = null;
            }
        }

        return $this->present($call, $client);
    }

    private function respond(string $id, string $client, string $action, array $input): array
    {
        $call = $this->findCall($id);
        if (!$call || !$this->canAccess($call)) {
            if ($action === 'end') {
                return [];
            }
            throw new DomainException('Esta ligação não está mais disponível.', 404);
        }

        $caller = (int) $call['caller_id'] === $this->userId;
        if ($action === 'accept' && !$caller) {
            $answer = self::description($input['sdp'] ?? null);
            $this->query(
                "UPDATE chat_audio_sessions
                 SET state = 'active', callee_client = ?, offer_sdp = NULL, answer_sdp = ?,
                     caller_until = DATE_ADD(NOW(), INTERVAL 60 SECOND),
                     callee_until = DATE_ADD(NOW(), INTERVAL 60 SECOND),
                     expires_at = DATE_ADD(NOW(), INTERVAL 60 SECOND)
                 WHERE id = ? AND state = 'ringing' AND expires_at > NOW()",
                [$client, $answer, $id]
            );
            $accepted = $this->findCall($id);
            if ($accepted && $accepted['state'] === 'active' && $accepted['callee_client'] === $client) {
                return ['call' => $this->present($accepted, $client)];
            }
        } elseif ($action === 'decline' && !$caller) {
            $this->finish($id, 'declined', "state = 'ringing'");
            return [];
        } elseif ($action === 'end') {
            $side = $caller ? 'caller' : 'callee';
            $conditions = $caller ? "state IN ('ringing', 'active')" : "state = 'active'";
            $this->finish($id, 'ended', "$conditions AND {$side}_client = ?", [$client]);
            return [];
        }

        throw new DomainException('Esta ligação não está mais disponível.', 409);
    }

    private function finish(string $id, string $state, string $conditions, array $params = []): void
    {
        $this->query(
            "UPDATE chat_audio_sessions
             SET state = ?, offer_sdp = NULL, answer_sdp = NULL, expires_at = DATE_ADD(NOW(), INTERVAL 25 SECOND)
             WHERE id = ? AND expires_at > NOW() AND $conditions",
            [$state, $id, ...$params]
        );
    }

    private function collectExpired(): void
    {
        $this->db->exec('DELETE FROM chat_audio_sessions WHERE expires_at <= NOW() ORDER BY expires_at LIMIT 100');
    }

    private function findCall(string $id): ?array
    {
        return $this->query(
            'SELECT * FROM chat_audio_sessions WHERE id = ? AND expires_at > NOW() AND (caller_id = ? OR callee_id = ?)',
            [$id, $this->userId, $this->userId]
        )->fetch() ?: null;
    }

    private function canAccess(array $call): bool
    {
        if ($this->tenantId !== null && (int) $call['tenant_id'] !== $this->tenantId) {
            return false;
        }

        $chat = $this->conversation($call['channel'], (int) $call['chat_id']);
        $peer = (int) $call['caller_id'] === $this->userId ? $call['callee_id'] : $call['caller_id'];
        return $chat && (int) $chat['tenant_id'] === (int) $call['tenant_id']
            && (int) $chat['peer_id'] === (int) $peer;
    }

    private function conversation(string $channel, int $chatId): ?array
    {
        if ($channel === 'support') {
            $staff = $this->tenantId === null;
            $self = $staff ? 'Attendant' : 'Customer';
            $peer = $staff ? 'Customer' : 'Attendant';
            $tenantScope = $staff ? '' : 'AND Chat.tenant_id = ?';
            $params = $staff ? [$chatId, $this->userId] : [$chatId, $this->userId, $this->tenantId];
            $membership = self::membership('Customer');
            return $this->query(
                "SELECT Chat.tenant_id, $peer.id AS peer_id
                 FROM support_chats AS Chat
                 JOIN tenants AS Tenant ON Tenant.id = Chat.tenant_id AND Tenant.status = 'active'
                 JOIN users AS Customer ON Customer.id = Chat.customer_user_id AND Customer.active = 1
                 JOIN users AS Attendant ON Attendant.id = Chat.attendant_user_id AND Attendant.active = 1 AND Attendant.type = 'root'
                 WHERE Chat.id = ? AND $self.id = ? $tenantScope AND Chat.status = 'open'
                   AND Customer.id <> Attendant.id AND $membership",
                $params
            )->fetch() ?: null;
        }

        if ($channel !== 'internal' || $this->tenantId === null) {
            return null;
        }
        $currentMember = self::membership('CurrentUser');
        $peerMember = self::membership('OtherUser');
        return $this->query(
            "SELECT Chat.tenant_id, OtherUser.id AS peer_id
             FROM internal_chats AS Chat
             JOIN tenants AS Tenant ON Tenant.id = Chat.tenant_id AND Tenant.status = 'active'
             JOIN internal_chat_participants AS CurrentParticipant
                ON CurrentParticipant.internal_chat_id = Chat.id AND CurrentParticipant.archived_at IS NULL
             JOIN users AS CurrentUser ON CurrentUser.id = CurrentParticipant.user_id AND CurrentUser.active = 1
             JOIN internal_chat_participants AS OtherParticipant
                ON OtherParticipant.internal_chat_id = Chat.id AND OtherParticipant.user_id <> CurrentUser.id
                   AND OtherParticipant.archived_at IS NULL
             JOIN users AS OtherUser ON OtherUser.id = OtherParticipant.user_id AND OtherUser.active = 1
             WHERE Chat.id = ? AND CurrentUser.id = ? AND Chat.tenant_id = ?
               AND Chat.chat_type = 'direct' AND Chat.status = 'active' AND $currentMember AND $peerMember
               AND (SELECT COUNT(*) FROM internal_chat_participants WHERE internal_chat_id = Chat.id) = 2",
            [$chatId, $this->userId, $this->tenantId]
        )->fetch() ?: null;
    }

    private static function membership(string $user): string
    {
        return "($user.tenant_id = Chat.tenant_id OR EXISTS (
            SELECT 1 FROM tenant_users WHERE tenant_id = Chat.tenant_id AND user_id = $user.id
        ))";
    }

    private function present(array $call, string $client): ?array
    {
        $caller = (int) $call['caller_id'] === $this->userId;
        $side = $caller ? 'caller' : 'callee';
        if (($caller || $call['state'] === 'active') && $call[$side . '_client'] !== $client) {
            return null;
        }

        $peer = $this->query(
            'SELECT COALESCE(NULLIF(Person.name, \'\'), Account.username)
             FROM users AS Account LEFT JOIN people AS Person ON Person.id = Account.person_id
             WHERE Account.id = ?',
            [$caller ? $call['callee_id'] : $call['caller_id']]
        )->fetchColumn();

        return [
            'id' => $call['id'],
            'channel' => $call['channel'],
            'state' => $call['state'],
            'incoming' => !$caller,
            'peer' => $peer ?: 'Participante',
            'sdp' => $caller ? $call['answer_sdp'] : $call['offer_sdp'],
        ];
    }

    private function query(string $sql, array $params): \PDOStatement
    {
        $statement = $this->db->prepare($sql);
        $statement->execute($params);
        return $statement;
    }

    private static function identifier(mixed $value): string
    {
        if (!is_string($value) || !preg_match('/\A[0-9a-f]{32}\z/', $value)) {
            throw new DomainException('Identificador de ligação inválido.', 422);
        }
        return $value;
    }

    private static function description(mixed $sdp): string
    {
        if (!is_string($sdp) || strlen($sdp) > 24000 || !str_starts_with($sdp, "v=0\r\n")
            || preg_match_all('/^m=/m', $sdp) !== 1 || !preg_match('/^m=audio [1-9][0-9]* /m', $sdp)) {
            throw new DomainException('Descrição de áudio inválida.', 422);
        }
        return $sdp;
    }

    private function iceServers(): array
    {
        if ($this->tenantId === null && !$this->query(
            "SELECT 1 FROM users WHERE id = ? AND active = 1 AND type = 'root'",
            [$this->userId]
        )->fetchColumn()) {
            throw new DomainException('Acesso negado às ligações de suporte.', 403);
        }

        $stun = getenv('VOICE_CALL_STUN_URLS');
        $stunUrls = self::urls($stun === false ? 'stun:stun.l.google.com:19302' : $stun, '/^stuns?:/i');
        $servers = $stunUrls ? [['urls' => $stunUrls]] : [];
        $turnUrls = self::urls((string) getenv('VOICE_CALL_TURN_URLS'), '/^turns?:/i');
        $secret = trim((string) getenv('VOICE_CALL_TURN_SECRET'));
        if ($turnUrls && $secret !== '') {
            $username = (time() + 86400) . ':' . $this->userId;
            $servers[] = [
                'urls' => $turnUrls,
                'username' => $username,
                'credential' => base64_encode(hash_hmac('sha1', $username, $secret, true)),
            ];
        }
        return $servers;
    }

    private static function urls(string $value, string $pattern): array
    {
        $urls = array_map('trim', explode(',', $value));
        return array_values(array_filter($urls, static fn (string $url): bool => preg_match($pattern, $url) === 1));
    }
}
