<?php

declare(strict_types=1);

namespace ManagerShared\ChatAudio;

use DomainException;
use PDO;
use PDOException;
use Throwable;

final class AudioMessage
{
    public const MAX_BYTES = 4194304;

    public function __construct(private PDO $db) {}

    public static function token(mixed $value): string
    {
        if (!is_string($value) || !preg_match('/\A[0-9a-f]{32}\z/', $value)) {
            throw new DomainException('Identificador de áudio inválido.', 422);
        }
        return $value;
    }

    public static function mime(string $data): string
    {
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->buffer($data);
        return match ($mime) {
            'audio/webm', 'video/webm' => 'audio/webm',
            'audio/ogg', 'application/ogg' => 'audio/ogg',
            'audio/mp4', 'video/mp4', 'audio/x-m4a' => 'audio/mp4',
            default => throw new DomainException('Formato de áudio não suportado. Grave novamente.', 422),
        };
    }

    /** Authorizes both playback of history and uploads against the live context. */
    public function conversation(string $channel, int $chatId, int $userId, ?int $tenantId, bool $writing = false): ?array
    {
        if ($channel === 'support') {
            $scope = $tenantId === null ? '' : 'AND Chat.tenant_id = ? AND Chat.customer_user_id = ?';
            $params = $tenantId === null ? [$chatId] : [$chatId, $tenantId, $userId];
            $status = $writing ? "AND Chat.status <> 'closed'" : '';
            return $this->query("SELECT Chat.* FROM support_chats Chat
                JOIN tenants Tenant ON Tenant.id = Chat.tenant_id AND Tenant.status = 'active'
                WHERE Chat.id = ? $scope $status", $params)->fetch(PDO::FETCH_ASSOC) ?: null;
        }
        if ($channel !== 'internal' || $tenantId === null) {
            return null;
        }
        $status = $writing ? "AND Chat.status = 'active'" : '';
        return $this->query("SELECT Chat.* FROM internal_chats Chat
            JOIN tenants Tenant ON Tenant.id = Chat.tenant_id AND Tenant.status = 'active'
            JOIN internal_chat_participants Participant ON Participant.internal_chat_id = Chat.id
            WHERE Chat.id = ? AND Chat.tenant_id = ? AND Participant.user_id = ?
              AND Participant.archived_at IS NULL $status", [$chatId, $tenantId, $userId])->fetch(PDO::FETCH_ASSOC) ?: null;
    }

    public function upload(string $channel, int $chatId, int $userId, ?int $tenantId, string $data): string
    {
        if ($data === '' || strlen($data) > self::MAX_BYTES) {
            throw new DomainException('O áudio deve ter até 4 MB.', 413);
        }
        $mime = self::mime($data);
        // A customer's first support message can create its conversation over WebSocket.
        if ($channel === 'support' && $chatId === 0 && $tenantId !== null) {
            $audioTenant = $tenantId;
        } else {
            $chat = $this->conversation($channel, $chatId, $userId, $tenantId, true);
            if (!$chat) {
                throw new DomainException('Conversa indisponível para enviar áudio.', 404);
            }
            $audioTenant = (int) $chat['tenant_id'];
        }
        $this->query('DELETE FROM chat_message_audio WHERE expires_at < NOW() LIMIT 20');
        // Bound abandoned uploads per user, including concurrent tabs.
        $pending = $this->query('SELECT COUNT(*) FROM chat_message_audio WHERE sender_user_id = ? AND expires_at IS NOT NULL', [$userId])->fetchColumn();
        if ((int) $pending >= 10) {
            throw new DomainException('Há muitos áudios pendentes. Aguarde alguns minutos.', 429);
        }
        $token = bin2hex(random_bytes(16));
        $this->query('INSERT INTO chat_message_audio
            (id, channel, chat_id, tenant_id, sender_user_id, mime_type, audio_data, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
            [$token, $channel, $chatId, $audioTenant, $userId, $mime, $data]);
        return $token;
    }

    /** Atomically consumes an upload and creates its message; retries reuse the message. */
    public function publish(string $token, string $channel, int $chatId, int $userId, int $tenantId, callable $create): array
    {
        self::token($token);
        $this->db->beginTransaction();
        try {
            $audio = $this->query('SELECT id, channel, chat_id, tenant_id, sender_user_id,
                support_message_id, internal_message_id, expires_at, expires_at > NOW() AS unexpired
                FROM chat_message_audio WHERE id = ? FOR UPDATE', [$token])->fetch(PDO::FETCH_ASSOC);
            if (!$audio || $audio['channel'] !== $channel || (int) $audio['sender_user_id'] !== $userId
                || (int) $audio['tenant_id'] !== $tenantId
                || ((int) $audio['chat_id'] !== $chatId && !($channel === 'support' && (int) $audio['chat_id'] === 0))) {
                throw new DomainException('Áudio indisponível para esta conversa.', 404);
            }
            $column = $channel === 'support' ? 'support_message_id' : 'internal_message_id';
            $table = $channel === 'support' ? 'support_chats_messages' : 'internal_chat_messages';
            $chatTable = $channel === 'support' ? 'support_chats' : 'internal_chats';
            $chat = $this->query("SELECT tenant_id, status FROM $chatTable WHERE id = ? FOR UPDATE", [$chatId])->fetch(PDO::FETCH_ASSOC);
            if (!$chat || (int) $chat['tenant_id'] !== $tenantId) {
                throw new DomainException('Conversa indisponível para enviar áudio.', 404);
            }
            if ($audio[$column] !== null) {
                $message = $this->query("SELECT * FROM $table WHERE id = ?", [$audio[$column]])->fetch(PDO::FETCH_ASSOC);
            } else {
                if ($chat['status'] === 'closed' || ($channel === 'internal' && $chat['status'] !== 'active')) {
                    throw new DomainException('Esta conversa não recebe novas mensagens.', 409);
                }
                if (!$audio['unexpired']) {
                    throw new DomainException('O áudio expirou. Grave novamente.', 410);
                }
                $message = $create();
                if (!$message || empty($message['id'])) {
                    throw new DomainException('Não foi possível enviar o áudio.', 422);
                }
                $this->query("UPDATE chat_message_audio SET $column = ?, chat_id = ?, expires_at = NULL WHERE id = ?", [$message['id'], $chatId, $token]);
            }
            $this->db->commit();
            $message['audio_id'] = $token;
            return $message;
        } catch (Throwable $error) {
            $this->db->rollBack();
            throw $error;
        }
    }

    public function enrich(string $channel, array $messages): array
    {
        if (!$messages) return [];
        $column = $channel === 'support' ? 'support_message_id' : 'internal_message_id';
        $ids = array_column($messages, 'id');
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        try {
            $rows = $this->query("SELECT id, $column AS message_id FROM chat_message_audio WHERE $column IN ($placeholders)", $ids)->fetchAll(PDO::FETCH_ASSOC);
        } catch (PDOException $error) {
            // Text chat remains available during rollout before the central migration.
            if (($error->errorInfo[1] ?? null) === 1146) return $messages;
            throw $error;
        }
        $audio = array_column($rows, 'id', 'message_id');
        foreach ($messages as &$message) {
            if (isset($audio[$message['id']])) $message['audio_id'] = $audio[$message['id']];
        }
        return $messages;
    }

    public function playback(string $token, int $userId, ?int $tenantId): array
    {
        self::token($token);
        $audio = $this->query('SELECT * FROM chat_message_audio WHERE id = ? AND expires_at IS NULL', [$token])->fetch(PDO::FETCH_ASSOC);
        if (!$audio || ($tenantId !== null && (int) $audio['tenant_id'] !== $tenantId)
            || !$this->conversation($audio['channel'], (int) $audio['chat_id'], $userId, $tenantId)) {
            throw new DomainException('Áudio não encontrado.', 404);
        }
        return $audio;
    }

    private function query(string $sql, array $params = []): \PDOStatement
    {
        $stmt = $this->db->prepare($sql);
        $stmt->execute($params);
        return $stmt;
    }
}
