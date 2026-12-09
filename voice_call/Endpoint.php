<?php

declare(strict_types=1);

namespace ManagerShared\VoiceCall;

use DomainException;
use PDOException;
use Throwable;

require_once __DIR__ . '/Signaling.php';

final class Endpoint
{
    public static function run(int $userId, ?int $tenantId, string $csrf): never
    {
        header('Cache-Control: no-store');
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            header('Allow: POST');
            self::json(['message' => 'Método não permitido.'], 405);
        }

        $contentType = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '', 2)[0]));
        if ($userId <= 0 || $contentType !== 'application/json' || $csrf === ''
            || !hash_equals($csrf, (string) ($_SERVER['HTTP_X_VOICE_CALL_CSRF'] ?? ''))) {
            self::json(['message' => 'A sessão da ligação expirou. Atualize a página.'], 403);
        }

        $raw = file_get_contents('php://input', false, null, 0, 40001);
        if ($raw === false || strlen($raw) > 40000) {
            self::json(['message' => 'Dados da ligação acima do limite.'], 413);
        }
        $input = json_decode($raw, true, 16);
        if (!is_array($input) || !array_key_exists('tenantId', $input) || $input['tenantId'] !== $tenantId) {
            self::json(['message' => 'O contexto da ligação mudou. Atualize a página.'], 403);
        }

        session_write_close();

        try {
            $signaling = new Signaling(\App\Core\Database::getManagerConnection(), $userId, $tenantId);
            self::json($signaling->dispatch($input));
        } catch (DomainException $error) {
            self::json(['message' => $error->getMessage()], $error->getCode());
        } catch (Throwable $error) {
            if ($error instanceof PDOException && ($error->errorInfo[1] ?? null) === 1146) {
                self::json(['message' => 'As ligações ainda não estão disponíveis.'], 503);
            }
            // Keep connection descriptions, which can contain network addresses, out of request logs.
            error_log('Chat audio signaling failed: ' . get_class($error) . ' (' . $error->getCode() . ')');
            self::json(['message' => 'A ligação está temporariamente indisponível.'], 500);
        }
    }

    private static function json(array $response, int $status = 200): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=UTF-8');
        echo json_encode($response, JSON_INVALID_UTF8_SUBSTITUTE);
        exit;
    }
}
