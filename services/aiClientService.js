/**
 * Shared 9Router AI client, URL SSRF sanitizer, and LLM JSON output cleaner.
 */

function isPrivateOrBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.onion')
  ) {
    return true;
  }

  // Block IPv4 loopback, link-local, metadata, and RFC1918 private ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // Block IPv6 ULA / link-local / IPv4-mapped loopback
  if (host.includes(':')) {
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('::ffff:')) {
      return true;
    }
  }

  return false;
}

/**
 * Sanitize and validate external HTTP(S) URLs, blocking local/private SSRF targets.
 */
export function sanitizeExternalHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (parsed.username || parsed.password) {
      return '';
    }
    if (isPrivateOrBlockedHostname(parsed.hostname)) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Strip Markdown fences and slice outermost JSON object from LLM text output.
 */
export function cleanJsonOutput(text) {
  if (!text || typeof text !== 'string') return null;
  let cleaned = text.trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/i, '').replace(/\s*```$/, '');
  }
  const startIdx = cleaned.indexOf('{');
  const endIdx = cleaned.lastIndexOf('}');
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    cleaned = cleaned.slice(startIdx, endIdx + 1);
  }
  return cleaned;
}

/**
 * Read 9Router configuration dynamically from environment variables.
 */
export function getRouterConfig() {
  const baseUrl = (process.env.VITE_9ROUTER_URL || process.env.ROUTER_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = (process.env.VITE_9ROUTER_KEY || process.env.ROUTER_API_KEY || '').trim();
  const primaryModel = (process.env.ROUTER_VISION_MODEL || 'ag/gemini-3.8-flash-high').trim();
  const fallbackModel = (process.env.ROUTER_FALLBACK_MODEL || 'gemini/gemini-3.8-flash').trim();
  return { baseUrl, apiKey, primaryModel, fallbackModel };
}

function isRetryableStatus(status) {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * Call 9Router /chat/completions with bounded total budget and non-retryable 4xx handling.
 */
export async function call9RouterChatCompletion({
  models,
  messages,
  temperature = 0.1,
  jsonMode = false,
  stream = false,
  circuitBreaker = null,
  perAttemptTimeoutMs = 25000,
  totalBudgetMs = 75000,
  maxRetries = 1,
  logPrefix = '[aiClientService]',
}) {
  if (circuitBreaker?.isOpen()) {
    throw new Error(`CircuitBreaker [${circuitBreaker.name}] sedang OPEN (cooldown kegagalan upstream aktif). Silakan coba 30 detik lagi.`);
  }

  const { baseUrl, apiKey, primaryModel, fallbackModel } = getRouterConfig();
  if (!baseUrl || !apiKey) {
    throw new Error('Konfigurasi 9Router belum disetel (ROUTER_BASE_URL dan ROUTER_API_KEY wajib tersedia).');
  }

  const endpoint = `${baseUrl}/chat/completions`;
  const candidateModels = Array.isArray(models) && models.length > 0 ? models : [primaryModel, fallbackModel];
  const deadline = Date.now() + totalBudgetMs;
  let lastError = null;

  for (const model of candidateModels) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 1500) {
        lastError = lastError || new Error('Batas waktu total permintaan AI terlampaui.');
        break;
      }

      if (attempt > 0) {
        const delayMs = Math.min(1200 * attempt + Math.floor(Math.random() * 250), Math.max(0, remainingMs - 1000));
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }

      const attemptBudget = Math.min(perAttemptTimeoutMs, Math.max(1500, deadline - Date.now()));
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), attemptBudget);

      try {
        const payload = {
          model,
          stream,
          temperature,
          messages,
        };
        if (jsonMode) {
          payload.response_format = { type: 'json_object' };
        }

        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          const httpErr = new Error(`9Router [${resp.status}]: ${errText}`);
          lastError = httpErr;

          // Authentication failures apply across all models
          if (resp.status === 401 || resp.status === 403) {
            throw httpErr;
          }
          // Permanent client/model errors (e.g. 400, 404 model_not_found) must not retry the same model
          if (!isRetryableStatus(resp.status)) {
            console.warn(`${logPrefix} Model ${model} mengembalikan HTTP ${resp.status} (non-retryable).`);
            break;
          }
          if (attempt < maxRetries) {
            console.warn(`${logPrefix} Model ${model} HTTP ${resp.status}, retry ke-${attempt + 2}...`);
            continue;
          }
          break;
        }

        const data = await resp.json();
        const content = data?.choices?.[0]?.message?.content || '';
        circuitBreaker?.recordSuccess();
        return { content, model, raw: data };
      } catch (err) {
        clearTimeout(timeout);
        lastError = err;
        console.warn(`${logPrefix} Percobaan model ${model} (ke-${attempt + 1}) gagal:`, err.message);
        if (err.message?.includes('9Router [401]') || err.message?.includes('9Router [403]')) {
          throw err;
        }
      }
    }

    if (Date.now() >= deadline) {
      break;
    }
  }

  const finalError = lastError || new Error('Semua model 9Router gagal merespons.');
  circuitBreaker?.recordFailure(finalError);
  throw finalError;
}

