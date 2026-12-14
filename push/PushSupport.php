<?php

declare(strict_types=1);

namespace ManagerPush;

use InvalidArgumentException;
use PDO;

/** Shared by the central sender and the tenant subscription controller. */
final class PushSupport
{
    public static function csrf(string $scope): string
    {
        if (empty($_SESSION[$scope]['push_csrf'])) {
            $_SESSION[$scope]['push_csrf'] = bin2hex(random_bytes(32));
        }
        return $_SESSION[$scope]['push_csrf'];
    }

    public static function validCsrf(string $scope, string $token): bool
    {
        $expected = $_SESSION[$scope]['push_csrf'] ?? '';
        return $expected !== '' && hash_equals($expected, $token);
    }

    public static function endpoint(string $endpoint): string
    {
        $parts = parse_url($endpoint);
        $host = strtolower((string) ($parts['host'] ?? ''));
        $allowed = in_array($host, ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com'], true)
            || str_ends_with($host, '.push.apple.com') || str_ends_with($host, '.notify.windows.com');
        if (strlen($endpoint) > 2048 || !$allowed || ($parts['scheme'] ?? '') !== 'https'
            || isset($parts['user']) || isset($parts['pass']) || isset($parts['fragment'])
            || (isset($parts['port']) && $parts['port'] !== 443)
            || preg_match('/[\x00-\x20\\\\]/', $endpoint)) {
            throw new InvalidArgumentException('Serviço de push inválido ou não suportado.');
        }
        return $endpoint;
    }

    public static function key(string $value, int $bytes): string
    {
        $decoded = base64_decode(strtr($value, '-_', '+/'), true);
        if (!preg_match('/^[A-Za-z0-9_-]+={0,2}$/', $value) || $decoded === false || strlen($decoded) !== $bytes
            || ($bytes === 65 && ord($decoded[0]) !== 4)) {
            throw new InvalidArgumentException('Chave de inscrição inválida.');
        }
        return rtrim($value, '=');
    }

    public static function targetPath(string $path): string
    {
        $path = trim($path);
        if (strlen($path) > 500 || preg_match('/[\x00-\x20\\\\:#]/', $path) || str_starts_with($path, '/')
            || str_contains($path, '..') || preg_match('/%0[ad]|%2f|%5c|%2e/i', $path)) {
            throw new InvalidArgumentException('Informe uma rota interna, como home ou task.');
        }
        return $path;
    }

    public static function managerUrl(string $url): string
    {
        $parts = parse_url($url);
        $local = in_array(strtolower((string) ($parts['host'] ?? '')), ['localhost', '127.0.0.1', '[::1]'], true);
        if (strlen($url)>499 || preg_match('/[\x00-\x20\\\\]/',$url) || !filter_var($url, FILTER_VALIDATE_URL) || (!($parts['scheme'] === 'https') && !($local && $parts['scheme'] === 'http'))
            || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])) {
            throw new InvalidArgumentException('URL do Manager deve usar HTTPS, ou HTTP em localhost.');
        }
        return rtrim($url, '/') . '/';
    }

    public static function hasAccess(PDO $db, int $tenantId, int $userId): bool
    {
        $stmt = $db->prepare("SELECT 1 FROM users u JOIN tenants t ON t.id = ? AND t.status = 'active'
            WHERE u.id = ? AND u.active = 1 AND (u.tenant_id = t.id OR EXISTS
            (SELECT 1 FROM tenant_users tu WHERE tu.user_id = u.id AND tu.tenant_id = t.id))");
        $stmt->execute([$tenantId, $userId]);
        return (bool) $stmt->fetchColumn();
    }

    /** One browser subscription belongs to its most recently activated account and tenant. */
    public static function subscribe(PDO $db, int $tenantId, int $userId, array $input, string $userAgent): void
    {
        if (!self::hasAccess($db, $tenantId, $userId)) {
            throw new InvalidArgumentException('Acesso ao tenant não autorizado.');
        }
        $endpoint = self::endpoint((string) ($input['endpoint'] ?? ''));
        $p256dh = self::key((string) ($input['keys']['p256dh'] ?? ''), 65);
        $auth = self::key((string) ($input['keys']['auth'] ?? ''), 16);
        $stmt = $db->prepare('INSERT INTO push_subscriptions (tenant_id,user_id,endpoint,endpoint_hash,p256dh,auth,user_agent)
            VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE tenant_id=VALUES(tenant_id),user_id=VALUES(user_id),
            p256dh=VALUES(p256dh),auth=VALUES(auth),user_agent=VALUES(user_agent),active=1,modified=NOW()');
        $stmt->execute([$tenantId, $userId, $endpoint, hash('sha256', $endpoint), $p256dh, $auth, mb_substr($userAgent, 0, 255)]);
    }

    public static function unsubscribe(PDO $db, int $tenantId, int $userId, string $endpoint): void
    {
        $stmt = $db->prepare('UPDATE push_subscriptions SET active=0,modified=NOW() WHERE endpoint_hash=? AND tenant_id=? AND user_id=?');
        $stmt->execute([hash('sha256', $endpoint), $tenantId, $userId]);
    }

    public static function ready(PDO $db): bool
    {
        $stmt = $db->query("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
            AND TABLE_NAME IN ('push_settings','push_subscriptions','push_campaigns','push_deliveries')");
        return (int) $stmt->fetchColumn() === 4;
    }

    /** Enumerate exactly the rows removed by the user/tenant deletion workflows. */
    public static function impact(PDO $db, ?int $tenantId, array $userIds): array
    {
        $result = [];
        [$where,$params] = self::contextWhere($tenantId,$userIds);
        foreach (['push_deliveries','push_subscriptions'] as $table) {
            $exists=$db->prepare('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?');
            $exists->execute([$table]);
            if (!$exists->fetchColumn()) continue;
            $stmt=$db->prepare("SELECT id,tenant_id,user_id FROM $table WHERE $where ORDER BY id");
            $stmt->execute($params);
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) $result[]=['table'=>$table]+$row;
        }
        return $result;
    }

    public static function deleteContext(PDO $db, ?int $tenantId, array $userIds): void
    {
        // Deliberately use the same inventory as the deletion preview, children first.
        foreach (self::impact($db,$tenantId,$userIds) as $row) {
            $stmt=$db->prepare('DELETE FROM ' . $row['table'] . ' WHERE id=?');$stmt->execute([$row['id']]);
        }
    }

    private static function contextWhere(?int $tenantId, array $userIds): array
    {
        $clauses=[];$params=[];
        if ($tenantId !== null) { $clauses[]='tenant_id=?';$params[]=$tenantId; }
        if ($userIds) { $clauses[]='user_id IN (' . implode(',',array_fill(0,count($userIds),'?')) . ')';$params=array_merge($params,array_map('intval',$userIds)); }
        return [$clauses ? implode(' OR ',$clauses) : '1=0',$params];
    }
}
