// Same-origin JSON client for the DONUT backend (see docs/auth-api.md, "Browser contract").
// - Relative /api URLs and the session cookie (credentials: same-origin).
// - Writes carry the readable CSRF cookie in X-CSRF-Token.
// - Errors use the shared envelope { error: { code, message, fields? }, request_id }.

export type ErrorEnvelope = {
  error?: { code?: string; message?: string; fields?: Record<string, string> } & Record<string, unknown>
  request_id?: string
}

export class ApiError extends Error {
  status: number
  code: string
  fields: Record<string, string>
  requestId: string | undefined
  /** Extra members of `error`, e.g. `current` on a version conflict. */
  extra: Record<string, unknown>

  constructor(status: number, code: string, message: string, fields: Record<string, string>, requestId: string | undefined, extra: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
    this.requestId = requestId
    this.extra = extra
  }
}

/** The server could not be reached (offline, proxy down). Nothing was sent or the reply was lost. */
export class NetworkError extends Error {
  constructor(message = 'The service could not be reached.') {
    super(message)
    this.name = 'NetworkError'
  }
}

const CSRF_COOKIE_NAMES = ['__Host-donut-csrf', 'donut-dev-csrf']

/** Reads the CSRF proof from a cookie string. The name depends on the backend environment. */
export function readCsrfToken(cookie: string): string | undefined {
  for (const part of cookie.split('; ')) {
    const eq = part.indexOf('=')
    if (eq > 0 && CSRF_COOKIE_NAMES.includes(part.slice(0, eq))) return decodeURIComponent(part.slice(eq + 1))
  }
  return undefined
}

type Hook = () => void
let onUnauthenticated: Hook | undefined
let onForbidden: Hook | undefined

/** Registers one callback for 401 UNAUTHENTICATED on any call (expired, revoked or disabled session). */
export function setUnauthenticatedHandler(handler: Hook | undefined) {
  onUnauthenticated = handler
}

/** A capability denial refreshes identity; it never retries the denied operation. */
export function setForbiddenHandler(handler: Hook | undefined) {
  onForbidden = handler
}

const authHandlers = () => ({ unauthenticated: onUnauthenticated, forbidden: onForbidden })

export type RequestOptions = {
  body?: unknown
  /** Multipart upload. The browser sets the Content-Type with its boundary. */
  form?: FormData
  /** A file sent as the raw request body (docs/case-import-api.md, section 5). */
  file?: Blob
  headers?: Record<string, string>
  signal?: AbortSignal
}

export type ApiResult<T> = { status: number; data: T }

export async function requestFull<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
  const handlers = authHandlers()
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers }
  if (options.body !== undefined && options.form === undefined && options.file === undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET') {
    const csrf = typeof document === 'undefined' ? undefined : readCsrfToken(document.cookie)
    if (csrf) headers['X-CSRF-Token'] = csrf
  }

  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: options.form ?? options.file ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
      signal: options.signal,
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new NetworkError()
  }

  if (response.status === 204) return { status: 204, data: undefined as T }

  let payload: unknown
  const type = response.headers.get('content-type') ?? ''
  if (type.includes('json')) {
    try { payload = await response.json() } catch { payload = undefined }
  }

  if (!response.ok) throw failure(response.status, payload, handlers)
  if (payload === undefined) throw new NetworkError('The service returned an invalid JSON response. Check the API connection.')
  return { status: response.status, data: payload as T }
}

function failure(status: number, payload: unknown, handlers: ReturnType<typeof authHandlers>): ApiError {
  const envelope = (payload ?? {}) as ErrorEnvelope
  const { code, message, fields, ...extra } = envelope.error ?? {}
  const error = new ApiError(
    status,
    typeof code === 'string' ? code : 'UNKNOWN',
    typeof message === 'string' ? message : 'The request failed.',
    fields && typeof fields === 'object' ? fields : {},
    envelope.request_id,
    extra,
  )
  if (error.status === 401 && error.code === 'UNAUTHENTICATED') handlers.unauthenticated?.()
  if (error.status === 403 && error.code === 'FORBIDDEN') handlers.forbidden?.()
  return error
}

/** Reads a binary resource, such as a private preview image. Errors use the same envelope as JSON calls. */
export async function requestBlob(path: string, signal?: AbortSignal, onHeaders?: (headers: Headers) => void): Promise<Blob> {
  const handlers = authHandlers()
  let response: Response
  try {
    response = await fetch(path, { credentials: 'same-origin', signal, cache: 'no-store' })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new NetworkError()
  }
  if (!response.ok) {
    let payload: unknown
    if ((response.headers.get('content-type') ?? '').includes('json')) {
      try { payload = await response.json() } catch { payload = undefined }
    }
    throw failure(response.status, payload, handlers)
  }
  onHeaders?.(response.headers)
  return response.blob()
}

export async function request<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, options: RequestOptions = {}): Promise<T> {
  return (await requestFull<T>(method, path, options)).data
}

/** Maps backend field keys such as "body.subject" to form field names ("subject"). */
export function formFieldErrors(error: ApiError): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, message] of Object.entries(error.fields)) {
    const name = key.startsWith('body.') ? key.slice(5) : key
    if (!(name in out)) out[name] = message
  }
  return out
}
