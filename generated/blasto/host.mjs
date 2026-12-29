// Implement the WASI Preview 1 imports used by generated programs. Never compile
// code from a request. `print` gets the text from each write and its size.
function wasi(program, values, variables, clock, print, more = {}) {
  const encoder = new TextEncoder()
  const args = ['blasto', ...values].map(s => encoder.encode(s + '\0'))
  const environment = variables.map(s => encoder.encode(s + '\0'))
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const exit = new Error('normal exit')
  let draws = 0
  const memory = () => new DataView(instance.exports.memory.buffer)
  const sizes = (items, count, size) => {
    memory().setUint32(count, items.length, true)
    memory().setUint32(size, items.reduce((n, s) => n + s.length, 0), true)
    return 0
  }
  const write = (items, pointers, offset) => {
    const view = memory()
    for (const item of items) {
      view.setUint32(pointers, offset, true)
      new Uint8Array(view.buffer, offset, item.length).set(item)
      pointers += 4
      offset += item.length
    }
    return 0
  }
  const instance = new WebAssembly.Instance(program, {
    wasi_snapshot_preview1: {
      args_sizes_get(count, size) { return sizes(args, count, size) },
      args_get(argv, offset) { return write(args, argv, offset) },
      environ_sizes_get(count, size) { return sizes(environment, count, size) },
      environ_get(pointers, offset) { return write(environment, pointers, offset) },
      clock_time_get(id, precision, result) {
        if (id !== 0 && id !== 1) return 28 // EINVAL
        const ms = clock ? clock[id] : id === 0 ? Date.now() : performance.now()
        memory().setBigUint64(result, BigInt(Math.floor(ms)) * 1000000n, true)
        return 0
      },
      // A request that starts again gets the same random bytes in the same order.
      random_get(offset, size) {
        const kept = clock?.random ?? []
        const bytes = kept[draws] ??= crypto.getRandomValues(new Uint8Array(size))
        draws += 1
        if (bytes.length !== size) return 28 // EINVAL
        new Uint8Array(memory().buffer, offset, size).set(bytes)
        return 0
      },
      fd_write(fd, vectors, count, written) {
        if (fd !== 1) return 8 // EBADF
        const view = memory()
        let total = 0
        for (let i = 0; i < count; i++) {
          const ptr = view.getUint32(vectors + 8 * i, true)
          const size = view.getUint32(vectors + 8 * i + 4, true)
          print(decoder.decode(new Uint8Array(view.buffer, ptr, size), { stream: true }), size)
          total += size
        }
        view.setUint32(written, total, true)
        return 0
      },
      proc_exit(code) {
        if (code === 0) throw exit
        throw new Error('WASI command failed')
      },
      ...more,
    },
  })
  const finish = () => print(decoder.decode(), 0)
  return { instance, exit, finish, memory }
}

// Give each invocation fresh memory, argv and stdout. Return everything it prints.
function capture(program, values, maxBytes = Infinity, variables = [], clock = null, more = {}) {
  let output = ''
  let remaining = maxBytes + 1 // Include the final newline from println!
  const { instance, exit, finish } = wasi(program, values, variables, clock, (text, size) => {
    if (size > remaining) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`)
    remaining -= size
    output += text
  }, more)
  try {
    instance.exports._start()
  } catch (error) {
    if (error !== exit) {
      error.printed = output
      throw error
    }
  }
  finish()
  return output
}

// Return the text without the last line break.
function invoke(program, values, maxBytes, variables, clock) {
  const output = capture(program, values, maxBytes, variables, clock)
  if (!output && clock) return '' // A program with its own main may print nothing.
  if (!output.endsWith('\n')) throw new Error('Missing output')
  return output.slice(0, -1)
}

// Send one checked REST request with Workers fetch. A reply starts with "="
// for text or "!" for a reason. Reasons never repeat a path or a key.
function blastoRestBaseOk(url, open = false) {
  if (typeof url !== 'string' || url.length > 2048 || /[^\x21-\x7e]/.test(url) || url.includes('@')) {
    return false
  }
  if (url.startsWith('https://') && url.length > 8) return true
  // Plain http may also reach a server on the same private network.
  if (open && /^http:\/\/[^/?#]/.test(url)) return true
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/
  return local.test(url)
}

// Read the address, the key and the project of a Sentry DSN, such as
// https://key@cafe.ingest.sentry.io/42.
function blastoRestDsn(dsn) {
  const match = /^(https?):\/\/([A-Za-z0-9]+)(?::[^@/]*)?@([^@]+)\/([A-Za-z0-9]+)$/.exec(dsn)
  if (!match || !blastoRestBaseOk(`${match[1]}://${match[3]}`)) return null
  return { base: `${match[1]}://${match[3]}`, key: match[2], project: match[4] }
}

function blastoRestB64(text) {
  return btoa(text)
}

// Find the short code of a refusal in a header, in XML or in JSON. A code is
// safe to show. The message beside it can quote names and values.
async function blastoRestCode(response) {
  let text = ''
  try {
    const decoder = new TextDecoder()
    for await (const chunk of response.body ?? []) {
      text += decoder.decode(chunk, { stream: true })
      if (text.length > 65536) break
    }
  } catch {}
  // Google puts a number in "code" and the word in "status".
  const found = response.headers.get('x-amzn-errortype')
    ?? response.headers.get('x-ms-error-code')
    ?? /<Code>([^<]*)</.exec(text)?.[1]
    ?? /"__type"\s*:\s*"([^"]*)"/.exec(text)?.[1]
    ?? /"code"\s*:\s*"([^"]*)"/.exec(text)?.[1]
    ?? /"status"\s*:\s*"([A-Z_]*)"/.exec(text)?.[1]
    ?? ''
  const code = found.split('#').pop().split(':')[0]
  return /^[A-Za-z0-9._]{1,64}$/.test(code) ? code : ''
}

// AWS also says that it is busy with HTTP 400 and one of these codes.
const blastoRestSlow = /^(BandwidthLimitExceeded|EC2ThrottledException|PriorRequestNotComplete|ProvisionedThroughputExceededException|RequestLimitExceeded|RequestThrottled(Exception)?|SlowDown|ThrottledException|Throttling(Exception)?)$/

// The bytes of a file arrive as base64 text behind a mark.
function blastoRestSent(body) {
  if (!body.startsWith('\0base64,')) return body
  return Uint8Array.from(atob(body.slice(8)), (c) => c.charCodeAt(0))
}

// Read up to 16 MiB as base64. Return null for more.
async function blastoRestBase64(parts) {
  let size = 0
  let binary = ''
  for await (const part of parts ?? []) {
    size += part.byteLength
    if (size > 16 * 1024 * 1024) return null
    for (let i = 0; i < part.length; i += 8192) binary += String.fromCharCode(...part.subarray(i, i + 8192))
  }
  return btoa(binary)
}

// An R2 binding takes options where a signed request has headers.
async function blastoRestStore(bucket, key, body, headers) {
  const httpMetadata = new Headers()
  const customMetadata = {}
  const onlyIf = new Headers()
  const options = { httpMetadata, customMetadata }
  for (const [given, value] of headers) {
    const name = given.toLowerCase()
    if (/^(content-(type|language|disposition|encoding)|cache-control|expires)$/.test(name)) httpMetadata.set(name, value)
    else if (name.startsWith('x-amz-meta-')) customMetadata[name.slice(11)] = value
    else if (/^if-(none-)?match$|^if-(un)?modified-since$/.test(name)) onlyIf.set(name, value)
    else if (name === 'x-amz-storage-class' && ['STANDARD', 'STANDARD_IA'].includes(value)) options.storageClass = value === 'STANDARD' ? 'Standard' : 'InfrequentAccess'
    else if (name === 'content-md5' && /^[A-Za-z0-9+/]{22}==$/.test(value)) options.md5 = blastoRestSent('\0base64,' + value)
    else return `!an R2 binding cannot use the ${given} header`
  }
  if ([...onlyIf].length) options.onlyIf = onlyIf
  return await bucket.put(key, blastoRestSent(body), options) === null ? '!HTTP 412 PreconditionFailed' : '=OK'
}

// The status, the headers and the body, even if the service refused.
function blastoRestWhole(response, binary) {
  const headers = new Map()
  for (const [name, value] of response.headers) {
    headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value)
  }
  let text = null
  try {
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {}
  if (text?.includes('\0')) text = null
  return JSON.stringify({
    status: response.status,
    headers: Object.fromEntries(headers),
    body: text ?? '',
    bodyBase64: text === null ? btoa(binary) : '',
  })
}

async function host_rest(request, env) {
  // A message of 1 MiB can take several times the room as JSON.
  const maxMiB = request.bytes || request.full || request.action === 'receive' ? 16 : 1
  const maxBytes = maxMiB * 1024 * 1024
  const read = (name) => (typeof env?.[name] === 'string' ? env[name] : '')
  const token = read(request.tokenEnv)
  if (!token && !['none', 'signed', 'signed-open'].includes(request.auth)) return `!missing environment variable ${request.tokenEnv}`
  if (!/^[\t -~]*$/.test(token)) {
    return `!environment variable ${request.tokenEnv} is not a valid header value`
  }
  const dsn = request.auth === 'dsn' ? blastoRestDsn(token) : null
  if (request.auth === 'dsn' && !dsn) return `!environment variable ${request.tokenEnv} is not a usable DSN`
  let base = dsn?.base ?? read(request.baseEnv)
  // Auth0 shows its domain without https.
  if (request.auth === 'domain' && base && !base.includes('://')) base = `https://${base}`
  if (!base) {
    if (!request.defaultBase) return `!missing environment variable ${request.baseEnv}`
    base = request.defaultBase
  } else if (!blastoRestBaseOk(base, request.auth === 'signed-open')) {
    return `!environment variable ${request.baseEnv} is not a usable web address`
  }
  if (!blastoRestBaseOk(base, request.auth === 'signed-open') && base !== request.defaultBase) {
    return `!environment variable ${request.baseEnv} is not a usable web address`
  }
  let path = request.path
  for (const [before, word] of [
    ['/Accounts/', 'ACCOUNT'],
    ['/accounts/', 'ACCOUNT'],
    ['marketplaceIds=', 'MARKETPLACE'],
  ]) {
    if (!request.userEnv || !path.includes(before + word)) continue
    const id = read(request.userEnv)
    if (!id) return `!missing environment variable ${request.userEnv}`
    if (!/^[A-Za-z0-9_.:@+=!-]{1,256}$/.test(id)) {
      return `!environment variable ${request.userEnv} is not a usable id`
    }
    path = path.replace(before + word, () => before + encodeURIComponent(id))
  }
  const [folder] = path.split('?')
  // Datadog takes in logs and new events at addresses of their own.
  if (request.auth === 'datadog' && request.method === 'POST') {
    if (folder === '/api/v2/logs') base = base.replace(/^https:\/\/api\./, 'https://http-intake.logs.')
    if (folder === '/api/v2/events') base = base.replace(/^https:\/\/api\./, 'https://event-management-intake.')
  }
  // The Firebase database takes an ID token or a database secret in the address.
  // A Google access token goes in a header.
  const inAddress = request.auth === 'firebase' && folder.endsWith('.json') && /^(eyJ.*|[A-Za-z0-9]{40})$/.test(token)
  if (inAddress) path += `${path.includes('?') ? '&' : '?'}auth=${encodeURIComponent(token)}`
  if (dsn) path = path.replace('PROJECT', dsn.project)
  // PagerDuty reads the key of an alert from the body.
  const body = request.auth === 'routing'
    ? request.body.replace('{', () => `{"routing_key":${JSON.stringify(token)},`)
    : blastoRestSent(request.body)
  const address = `${base.replace(/\/+$/, '')}${path}`
  const headers = new Headers({ 'User-Agent': 'blasto' })
  if (request.contentType) headers.set('Content-Type', request.contentType)
  for (const [name, value] of request.extra ?? []) headers.set(name, value)
  if (request.auth === 'basic') {
    const user = read(request.userEnv)
    if (!user) return `!missing environment variable ${request.userEnv}`
    headers.set('Authorization', `Basic ${blastoRestB64(`${user}:${token}`)}`)
  } else if (['routing', 'none', 'signed', 'signed-open'].includes(request.auth) || inAddress) {
    // The key is already in its place, or this path takes none.
  } else if (dsn) {
    headers.set(request.authHeader, `Sentry sentry_version=7, sentry_client=blasto/1.0, sentry_key=${dsn.key}`)
  } else if (request.auth === 'pagerduty') {
    headers.set(request.authHeader, `Token token=${token}`)
  } else if (['bearer', 'domain', 'firebase'].includes(request.auth)) {
    // Some people save a token with this word already in front.
    headers.set(request.authHeader, `Bearer ${token.replace(/^Bearer /, '')}`)
  } else if (request.auth === 'amqp') {
    // Read the user name and password in the address of a RabbitMQ server.
    const [, sign = 'guest:guest'] = /^[^:]*:\/\/(?:([^@/?]*)@)?/.exec(token) ?? [null, null]
    let pair
    try {
      const cut = sign.indexOf(':')
      pair = (cut < 0 ? [sign, ''] : [sign.slice(0, cut), sign.slice(cut + 1)]).map(decodeURIComponent)
    } catch {}
    if (!pair || pair[0].includes(':')) return `!write ${request.tokenEnv} as amqps://user:password@host/area`
    headers.set(request.authHeader, `Basic ${blastoRestB64(String.fromCharCode(...new TextEncoder().encode(pair.join(':'))))}`)
  } else if (request.auth === 'pair') {
    headers.set(request.authHeader, `Basic ${blastoRestB64(token)}`)
  } else if (request.auth === 'oauth') {
    const key = read(request.userEnv)
    if (!key) return `!missing environment variable ${request.userEnv}`
    if (!/^[!#-~]+$/.test(key) || token.includes('"')) return '!the Trello sign-in is not a valid header value'
    headers.set(request.authHeader, `OAuth oauth_consumer_key="${key}", oauth_token="${token}"`)
  } else if (request.auth === 'personal' && !token.startsWith('pk_')) {
    headers.set(request.authHeader, `Bearer ${token}`)
  } else if (request.auth === 'bot') {
    headers.set(request.authHeader, `Bot ${token}`)
  } else {
    headers.set(request.authHeader, token)
  }
  const more = request.userEnv ? read(request.userEnv) : ''
  if (['supabase', 'datadog'].includes(request.auth) && !/^[\t -~]*$/.test(more)) {
    return `!environment variable ${request.userEnv} is not a valid header value`
  }
  if (request.auth === 'supabase') {
    // Only the older keys are tokens too. The token of a person comes first.
    if (token.startsWith('eyJ') && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
    if (more) headers.set(request.method === 'GET' ? 'Accept-Profile' : 'Content-Profile', more)
  } else if (request.auth === 'datadog' && more) {
    headers.set('DD-APPLICATION-KEY', more)
  }
  const retries = request.retries ?? 2
  const end = Date.now() + (request.timeoutMs ?? 30000)
  for (let attempt = 0; ; attempt++) {
    try {
      let response = await fetch(address, {
        method: request.method,
        headers,
        body: body || undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1, end - Date.now())),
      })
      // A service can keep a file at another address. AWS redirects only when
      // the bucket is in another region.
      const file = request.method === 'GET' && (request.bytes || request.action === 'download')
      const moved = () => file && [301, 302, 303, 307, 308].includes(response.status)
      const follows = ['gcp', 'azure'].includes(request.module) && moved()
      const refused = !request.full && request.auth.startsWith('signed') && !response.ok && !follows
      let code = refused ? await blastoRestCode(response) : ''
      // A caller who wants the whole reply still needs its text after this.
      if (request.full && request.auth.startsWith('signed') && !response.ok && response.status !== 304) {
        const { status, headers } = response
        const chunks = []
        let size = 0
        for await (const chunk of response.body ?? []) {
          size += chunk.byteLength
          if (size > maxBytes) return `!the reply exceeds ${maxMiB} MiB`
          chunks.push(chunk)
        }
        const body = new Blob(chunks)
        code = await blastoRestCode(new Response(body, { headers }))
        response = new Response(body, { status, headers })
      }
      const again = response.status === 429 || response.status >= 500 || blastoRestSlow.test(code)
      if (again && attempt < retries && Date.now() + 500 * 2 ** attempt < end) {
        if (!refused) await response.body?.cancel()
        await new Promise((resolve) => setTimeout(resolve, Math.min(500 * 2 ** attempt, 30000)))
        continue
      }
      if (refused) return `!HTTP ${response.status} ${code}`
      // Ask at the other address without the token.
      let at = new URL(address)
      for (let hop = 0; moved(); hop++) {
        const next = URL.parse(response.headers.get('location') ?? '', at)
        await response.body?.cancel()
        if (hop === 3) return '!the file moved too many times'
        if (!next || (next.protocol !== 'https:' && next.origin !== new URL(address).origin)) {
          return '!the service sent an address that is not usable'
        }
        at = next
        response = await fetch(at, {
          headers: { 'User-Agent': 'blasto' },
          redirect: 'manual',
          signal: AbortSignal.timeout(Math.max(1, end - Date.now())),
        })
      }
      if (!response.ok && !request.full) {
        await response.body?.cancel()
        return `!HTTP ${response.status}`
      }
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      let size = 0
      let text = ''
      let binary = ''
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength
        if (size > maxBytes) return `!the reply exceeds ${maxMiB} MiB`
        if (request.bytes || request.full) {
          for (let i = 0; i < chunk.length; i += 8192) {
            binary += String.fromCharCode(...chunk.subarray(i, i + 8192))
          }
          continue
        }
        try {
          text += decoder.decode(chunk, { stream: true })
        } catch {
          return '!the reply is not UTF-8 text'
        }
      }
      if (request.bytes) return '=' + btoa(binary)
      if (request.full) return '=' + blastoRestWhole(response, binary)
      try {
        text += decoder.decode()
      } catch {
        return '!the reply is not UTF-8 text'
      }
      // LinkedIn names a new post in a header and leaves the reply empty.
      const id = response.headers.get('x-restli-id')
      if (!text && id) return '=' + JSON.stringify({ id })
      return text.includes('\0') ? '!the reply is not UTF-8 text' : '=' + text
    } catch (error) {
      const late = error?.name === 'TimeoutError'
      if (!late && attempt < retries && Date.now() + 500 * 2 ** attempt < end) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(500 * 2 ** attempt, 30000)))
        continue
      }
      return late ? '!the service took too long to answer' : '!the service call failed'
    }
  }
}

// Sign one checked request the way AWS wants it, with Web Crypto, and send it.
// Reasons never repeat a name, a key or a value.
async function host_sign(sign, env) {
  const { request, service } = sign
  const read = (name) => (typeof env?.[name] === 'string' ? env[name] : '')
  const missing = (name) => `!missing environment variable ${name}`
  const id = read(sign.idEnv)
  const secret = read(sign.secretEnv)
  if (!id) return missing(sign.idEnv)
  if (!secret) return missing(sign.secretEnv)
  const token = read(sign.sessionEnv)
  if (!/^[ -~]*$/.test(id + token)) return '!the access key is not a valid header value'
  let region = sign.region || read(sign.regionEnv)
  if (!region && sign.regionEnv === 'AWS_REGION') region = read('AWS_DEFAULT_REGION')
  if (!region) return missing(sign.regionEnv)
  // The region becomes part of the address that receives the signed request.
  if (!/^[a-z0-9-]{1,63}$/.test(region)) {
    const example = sign.regionEnv.startsWith('DO_') ? 'nyc3' : 'us-east-1'
    return `!environment variable ${sign.regionEnv} must hold a region such as ${example}`
  }
  let base = read(request.baseEnv)
  if (!base) {
    // Two groups of regions have a site of their own.
    const site = region.startsWith('cn-') ? '.amazonaws.com.cn' : region.startsWith('eusc-') ? '.amazonaws.eu' : '.amazonaws.com'
    base = request.defaultBase.replaceAll('REGION', region).replace(/\.amazonaws\.com$/, site)
  }
  if (base.includes('ACCOUNT') && sign.accountEnv) {
    const account = read(sign.accountEnv)
    if (!account) return missing(sign.accountEnv)
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(account)) return `!environment variable ${sign.accountEnv} is not a usable id`
    base = base.replaceAll('ACCOUNT', account)
  }
  if (!blastoRestBaseOk(base, request.auth === 'signed-open')) return `!environment variable ${request.baseEnv} is not a usable web address`
  let path = request.path
  if (sign.bucketEnv && /^\/BUCKET($|[/?])/.test(path)) {
    const bucket = read(sign.bucketEnv)
    if (!bucket) return missing(sign.bucketEnv)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(bucket)) {
      return `!environment variable ${sign.bucketEnv} is not a usable bucket name`
    }
    path = `/${bucket}${path.slice(7)}`
    // The dashboard shows an address that already ends with the bucket.
    base = base.replace(/\/+$/, '')
    if (base.endsWith(`/${bucket}`)) base = base.slice(0, -bucket.length - 1)
  }
  const encoder = new TextEncoder()
  const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
  const hash = async (data) => hex(await crypto.subtle.digest('SHA-256', data))
  const hmac = async (key, text) => {
    const signer = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    return crypto.subtle.sign('HMAC', signer, encoder.encode(text))
  }
  const url = new URL(base.replace(/\/+$/, '') + path)
  const time = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const scope = `${time.slice(0, 8)}/${region}/${service}/aws4_request`
  const signature = async (text) => {
    let signer = encoder.encode('AWS4' + secret)
    for (const part of scope.split('/')) signer = await hmac(signer, part)
    return hex(await hmac(signer, `AWS4-HMAC-SHA256\n${time}\n${scope}\n${await hash(encoder.encode(text))}`))
  }
  if (request.action === 'link') {
    // Put the signature in the address, so another program can send the file.
    const encode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    const query = [
      'X-Amz-Algorithm=AWS4-HMAC-SHA256', `X-Amz-Credential=${encode(`${id}/${scope}`)}`,
      `X-Amz-Date=${time}`, url.search.slice(1),
      ...(token ? [`X-Amz-Security-Token=${encode(token)}`] : []), 'X-Amz-SignedHeaders=host',
    ].join('&')
    const text = [request.method, url.pathname, query, `host:${url.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
    return `=${url.origin}${url.pathname}?${query}&X-Amz-Signature=${await signature(text)}`
  }
  const sent = blastoRestSent(request.body)
  const body = await hash(typeof sent === 'string' ? encoder.encode(sent) : sent)
  const added = [['X-Amz-Date', time], ['X-Amz-Content-Sha256', body]]
  if (token) added.push(['X-Amz-Security-Token', token])
  const signed = new Map([['host', url.host]])
  if (request.contentType) signed.set('content-type', request.contentType)
  for (const [name, value] of [...request.extra, ...added]) {
    const lower = name.toLowerCase()
    if (lower.startsWith('x-amz-') || ['content-type', 'content-md5'].includes(lower)) {
      signed.set(lower, value.trim().replace(/[ \t]+/g, ' '))
    }
  }
  const names = [...signed.keys()].sort()
  const lines = names.map((name) => `${name}:${signed.get(name)}\n`).join('')
  // S3 signs a path as it is sent. Every other service encodes it once more.
  const folder = service.startsWith('s3')
    ? url.pathname
    : url.pathname.split('/').map(encodeURIComponent).join('/')
  const text = [request.method, folder, url.search.slice(1), lines, names.join(';'), body].join('\n')
  added.push([
    'Authorization',
    `AWS4-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${await signature(text)}`,
  ])
  return host_rest({ ...request, path, defaultBase: base, baseEnv: '', extra: [...request.extra, ...added] }, env)
}

// Send one message through a mail server. The program already checked and wrote
// the message. Reasons never repeat an address, a password or a server's text.
async function host_smtp(request, env) {
  let open
  let timer
  let sent = false
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject('the mail server took too long to answer. The message may still have been sent'), 30000)
  })
  // A string is a fixed reason. Anything else could hold private details.
  try {
    const work = smtpRun(request, env, socket => { open = socket }, () => { sent = true })
    return '=' + await Promise.race([work, late])
  } catch (error) {
    if (typeof error === 'string') return '!' + error
    return sent
      ? '!the mail server did not confirm the message. It may still have been sent'
      : '!could not connect to the mail server'
  } finally {
    clearTimeout(timer)
    try { open?.close()?.catch(() => {}) } catch {}
  }
}

async function smtpRun(request, env, opened, sending) {
  const { sign, relay, startTls } = request
  // A connected account brings its own token and address.
  const byToken = Boolean(sign.token || request.token)
  const [url, user, password] = [
    [sign.url, request.url], [sign.user, request.user], [sign.token, request.token || request.password],
  ].map(([given, name]) => {
    if (given) return given
    // Nobody signs in to a relay.
    if (relay && name !== request.url) return ''
    const value = env?.[name]
    if (typeof value !== 'string' || !value) throw `missing environment variable ${name}`
    return value
  })
  const from = request.from || user
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/i.test(from) || from.length > 254) {
    throw 'add from to the message, since the user name is not an address'
  }
  const { hostname, port, secure } = smtpPlace(url, request.url)
  const local = ['127.0.0.1', '::1', 'localhost'].includes(hostname)
  if (port === 25 && !local && !blastoOwnConnect()) throw 'a Worker cannot use port 25. Use port 465 or 587'

  const connect = await blastoConnect()
  let socket = connect({ hostname, port }, { secureTransport: secure ? 'on' : 'starttls', allowHalfOpen: false })
  opened(socket)
  let line = smtpLine(socket)
  if ((await line.read()).code !== 220) throw 'the mail server is not ready'
  let offers = await line.hello()
  // Send to a relay as the address says. A private server often has a
  // certificate that nobody can check. startTls asks for one that Blasto can.
  if (!secure && (!relay || startTls)) {
    if (offers.includes('STARTTLS')) {
      // Anything sent before the safe connection could be forged.
      if ((await line.ask('STARTTLS\r\n')).code !== 220 || line.held()) {
        throw 'could not make a safe connection to the mail server'
      }
      line.release()
      socket = socket.startTls()
      opened(socket)
      line = smtpLine(socket)
      offers = await line.hello()
    } else if (!local || startTls) {
      throw 'the mail server does not offer a safe connection, so nothing was sent'
    }
  }

  const ways = offers.find(offer => offer.startsWith('AUTH '))?.split(' ') ?? []
  let code = 235
  if (relay) {
    // The server trusts this computer.
  } else if (byToken) {
    if (!ways.includes('XOAUTH2')) throw 'the mail server does not accept an access token'
    const proof = smtpBase64(`user=${user}\x01auth=Bearer ${password}\x01\x01`);
    ({ code } = await line.ask(`AUTH XOAUTH2 ${proof}\r\n`))
    // The server explains a refusal and wants an empty answer.
    if (code === 334) ({ code } = await line.ask('\r\n'))
  } else if (ways.includes('PLAIN')) {
    ({ code } = await line.ask(`AUTH PLAIN ${smtpBase64(`\0${user}\0${password}`)}\r\n`))
  } else if (ways.includes('LOGIN')) {
    ({ code } = await line.ask('AUTH LOGIN\r\n'))
    for (const text of [user, password]) {
      if (code === 334) ({ code } = await line.ask(smtpBase64(text) + '\r\n'))
    }
  } else if (!local) {
    throw 'the mail server does not accept a user name and password'
  }
  if (code !== 235) throw `the mail server refused the user name or ${byToken ? 'access token' : 'password'}`

  const step = async (text, what, ...right) => {
    const { code } = await line.ask(text)
    if (!right.includes(code)) throw `the mail server refused ${what} with code ${code}`
  }
  await step(`MAIL FROM:<${from}>\r\n`, 'the sender', 250)
  // Send to everyone or to nobody.
  for (const to of request.to) await step(`RCPT TO:<${to}>\r\n`, 'a recipient', 250, 251)
  await step('DATA\r\n', 'the message', 354)
  sending()
  const date = new Date().toUTCString().replace('GMT', '+0000')
  const id = `${crypto.randomUUID()}@${from.split('@')[1]}`
  const sender = request.from ? '' : `From: ${from}\r\n`
  await step(`Date: ${date}\r\nMessage-ID: <${id}>\r\n${sender}${request.mail}.\r\n`, 'the message', 250)
  await line.write('QUIT\r\n').catch(() => {})
  return 'OK'
}

// Read smtps://host, smtp://host:587 or host:587. Port 465 is encrypted from
// the start.
function smtpPlace(url, name) {
  const parts = /^(?:(smtps?):\/\/)?(?:\[([0-9a-f:.]+)\]|([a-z0-9.-]+))(?::(\d{1,5}))?\/*$/i.exec(url.trim())
  const port = Number(parts?.[4] ?? (parts?.[1] === 'smtps' ? 465 : 587))
  if (!parts || port < 1 || port > 65535) {
    throw `write ${name} as smtps://mail.example.com or smtp://mail.example.com:587`
  }
  return { hostname: parts[2] ?? parts[3], port, secure: parts[1] === 'smtps' || port === 465 }
}

function smtpBase64(text) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)))
}

function smtpLine(socket) {
  // A failed connection also rejects these. The read below reports it.
  socket.opened?.catch(() => {})
  socket.closed?.catch(() => {})
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  reader.closed.catch(() => {})
  writer.closed.catch(() => {})
  const decoder = new TextDecoder()
  let held = ''
  const line = {
    held: () => held,
    write: text => writer.write(new TextEncoder().encode(text)),
    async read() {
      const lines = []
      for (;;) {
        for (let end; (end = held.indexOf('\n')) !== -1;) {
          const text = held.slice(0, end).trimEnd()
          held = held.slice(end + 1)
          const parts = /^(\d{3})(?:([ -])(.*))?$/.exec(text)
          if (!parts) throw 'the address did not answer like a mail server'
          lines.push(parts[3] ?? '')
          if (parts[2] !== '-') return { code: Number(parts[1]), lines }
        }
        const { value, done } = await reader.read()
        if (done || held.length + lines.length > 65536) throw new Error('closed')
        held += decoder.decode(value, { stream: true })
      }
    },
    async ask(text) {
      await line.write(text)
      return line.read()
    },
    async hello() {
      const { code, lines } = await line.ask('EHLO blasto.invalid\r\n')
      if (code !== 250) throw 'the address did not answer like a mail server'
      return lines.map(text => text.toUpperCase())
    },
    release() {
      reader.releaseLock()
      writer.releaseLock()
    },
  }
  return line
}

// Send one checked request with Workers fetch. A reply starts with "=" for
// text or "!" for a reason. Reasons never repeat an address or a secret.
async function host_http(request, env, run) {
  const { shape, maxBytes } = request
  if (shape === 'next') return run.open.get(request.stream)?.next() ?? '='
  if (shape === 'close') {
    run.open.get(request.stream)?.close()
    run.open.delete(request.stream)
    return '=OK'
  }
  const full = shape === 'full' || shape === 'fullBase64'
  const service = request.serviceBinding ? env?.[request.serviceBinding] : null
  if (request.serviceBinding && typeof service?.fetch !== 'function') {
    return `!missing service binding ${request.serviceBinding}`
  }
  const secrets = []
  for (const [name, prefix, key] of request.secrets) {
    const secret = env?.[key]
    if (typeof secret !== 'string' || !secret) return `!missing environment variable ${key}`
    if (!/^[\t -~]*$/.test(secret)) return `!environment variable ${key} is not a valid header value`
    secrets.push([name, prefix + secret])
  }
  if (request.basicEnv) {
    let secret = env?.[request.basicEnv]
    if (typeof secret !== 'string' || !secret) return `!missing environment variable ${request.basicEnv}`
    if (!secret.includes(':')) secret += ':'
    if (!/^[\t -~]*$/.test(secret)) return `!environment variable ${request.basicEnv} is not a valid header value`
    secrets.push(['Authorization', 'Basic ' + btoa(secret)])
  }
  let bodyText = request.body || ''
  // Bytes that are not text can only be a form here. The fields go in front.
  let bytes = request.bodyBase64 ? Uint8Array.from(atob(request.bodyBase64), c => c.charCodeAt(0)) : null
  if (request.jsonEnv?.length) {
    // The program checked the body. It is a form or a JSON object.
    const fields = []
    for (const [name, key] of request.jsonEnv) {
      const secret = env?.[key]
      if (typeof secret !== 'string' || !secret) return `!missing environment variable ${key}`
      fields.push(request.form
        ? String(new URLSearchParams([[name, secret]]))
        : `${JSON.stringify(name)}:${JSON.stringify(secret)}`)
    }
    if (bytes) {
      const first = new TextEncoder().encode(fields.join('&') + '&')
      const all = new Uint8Array(first.length + bytes.length)
      all.set(first)
      all.set(bytes, first.length)
      bytes = all
    }
    else if (request.form) bodyText = [...fields, ...bodyText ? [bodyText] : []].join('&')
    else bodyText = `{${fields}${bodyText === '{}' ? '' : ','}${bodyText.slice(1)}`
  }
  let address = request.url
  if (request.queryEnv?.length) {
    const url = new URL(address)
    for (const [name, key] of request.queryEnv) {
      const secret = env?.[key]
      if (typeof secret !== 'string' || !secret) return `!missing environment variable ${key}`
      url.searchParams.set(name, secret)
    }
    address = url.href
  }
  const sent = bytes ?? (bodyText || undefined)
  // One limit covers every try, redirect and wait.
  const end = Date.now() + request.timeoutMs
  // A stream may take longer than one limit. Its limit covers the start and
  // then each wait for more text.
  const control = shape === 'stream' || shape === 'socket' ? new AbortController() : null
  const signal = control?.signal ?? AbortSignal.timeout(request.timeoutMs)
  const timer = control && setTimeout(() => control.abort(), request.timeoutMs)
  const problem = (reason, again = false) => ({ reason: '!' + reason, again })

  async function attempt() {
    let { method } = request
    let url = new URL(address)
    let body = sent
    let dropped = false
    let trusted = true
    for (let followed = 0; ; followed++) {
      const headers = new Headers(request.headers)
      if (dropped) headers.delete('content-type')
      if (trusted) for (const [name, value] of secrets) headers.set(name, value)
      // A redirect could carry a secret header to another site. Follow one
      // only when asked, with the checks below.
      const options = { method, headers, body, redirect: 'manual', signal }
      // A redirect to another site leaves the bound Worker for good.
      const response = service && trusted
        ? await service.fetch(url.href, options)
        : await fetch(url.href, options)
      const { status } = response
      const place = response.headers.get('location')
      const moved = [301, 302, 303, 307, 308].includes(status)
      if (!moved || place === null || !request.redirects) return read(response, url.href)
      await response.body?.cancel()
      if (followed === request.redirects) return problem('too many redirects')
      let next
      try {
        next = new URL(place, url)
      } catch {}
      const safe = next && (next.protocol === 'https:' || next.protocol === url.protocol)
      if (!safe || next.username || next.password) {
        return problem('a redirect leads to an address that is not safe to open')
      }
      // Another site never sees a secret, even if it sends the call back.
      trusted &&= next.origin === url.origin
      // Follow the same rules as a browser. Only 307 and 308 repeat a POST.
      if ((status === 303 && method !== 'HEAD') || (status < 303 && method === 'POST')) {
        method = 'GET'
        body = undefined
        dropped = true
      }
      url = next
    }
  }

  async function read(response, url) {
    const { status, ok } = response
    if (shape === 'socket' && status === 101) {
      clearTimeout(timer)
      return { text: run.opened(response) }
    }
    const again = status === 429 || status >= 500
    const retryAfter = response.headers.get('retry-after')
    if (!ok && !full) {
      await response.body?.cancel()
      return { ...problem(`HTTP ${status}`, again), retryAfter }
    }
    if (shape === 'socket') {
      await response.body?.cancel()
      return problem('the server did not open a WebSocket')
    }
    if (control) {
      clearTimeout(timer)
      run.open.set(request.stream, blastoHttpStream(request, run, response.body, control))
      return { text: '=' }
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength
      if (size > maxBytes) {
        const limit = maxBytes % 1048576 ? `${maxBytes} bytes` : `${maxBytes / 1048576} MiB`
        return problem(`the reply exceeds ${limit}`)
      }
      chunks.push(chunk)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    const base64 = () => {
      let binary = ''
      for (let i = 0; i < size; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
      }
      return btoa(binary)
    }
    if (shape === 'base64') return { text: '=' + base64() }
    let text = null
    if (shape !== 'fullBase64') {
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch {}
      if (text?.includes('\0')) text = null
    }
    if (!full) return text === null ? problem('the reply is not UTF-8 text') : { text: '=' + text }
    const headers = new Map()
    for (const [name, value] of response.headers) {
      headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value)
    }
    const reply = {
      status,
      headers: Object.fromEntries(headers),
      body: text ?? '',
      bodyBase64: text === null ? base64() : '',
      url,
    }
    return { text: '=' + JSON.stringify(reply), again, retryAfter }
  }

  // Read Retry-After as seconds or as a date, and return milliseconds.
  function hint(value) {
    if (/^\d+$/.test(value?.trim() ?? '')) return Number(value) * 1000
    const date = / GMT$/.test(value ?? '') ? Date.parse(value) : NaN
    return Number.isNaN(date) ? null : Math.max(0, date - Date.now())
  }

  for (let tries = 0; ; tries++) {
    let result
    try {
      result = await attempt()
    } catch (error) {
      const late = error?.name === 'TimeoutError' || signal.aborted
      result = problem(late ? 'request timed out' : 'request failed', !late)
    }
    const wait = hint(result.retryAfter) ?? Math.min(request.retryDelayMs * 2 ** tries, 30000)
    if (!result.again || tries === request.retries || Date.now() + wait >= end) {
      clearTimeout(timer)
      return result.text ?? result.reason
    }
    await new Promise(resolve => setTimeout(resolve, wait))
  }
}

// Read ahead a little, so one answer holds all the text that has arrived.
function blastoHttpStream({ stream, maxBytes, timeoutMs }, run, body, control) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const ahead = 262144
  let text = ''
  let size = 0
  let done = body ? null : '='
  let wake = () => {}
  let resume = () => {}
  const read = async () => {
    try {
      for await (const chunk of body) {
        size += chunk.byteLength
        if (size > maxBytes) return `!the reply exceeds ${maxBytes / 1048576} MiB`
        let part
        try {
          part = decoder.decode(chunk, { stream: true })
        } catch {}
        if (part === undefined || part.includes('\0')) return '!the reply is not UTF-8 text'
        text += part
        // A part can hold only the start of a character.
        if (text) wake()
        if (text.length > ahead) await new Promise(ready => { resume = ready })
      }
    } catch {
      return '!could not read the reply'
    }
    try {
      decoder.decode()
      return '='
    } catch {
      return '!the reply is not UTF-8 text'
    }
  }
  if (body) {
    read().then(result => {
      done ??= result
      wake()
    })
  }
  const close = () => {
    control.abort()
    resume()
  }
  return {
    close,
    async next() {
      if (!text && done === null) {
        const timer = setTimeout(() => {
          done ??= '!request timed out'
          close()
          wake()
        }, timeoutMs)
        await new Promise(ready => { wake = ready })
        clearTimeout(timer)
      }
      if (text) {
        const part = '=' + text
        text = ''
        resume()
        return part
      }
      // Leaving the loop early cancels the rest of the reply.
      run.open.delete(stream)
      return done
    },
  }
}

// Answer one checked request with Web Crypto. A reply starts with "=" for text
// or "!" for a reason. Reasons never repeat a key or a text. Results match the
// native program, so either one can read what the other made.
async function host_crypto(request, env) {
  const { action, text, expected, count, keyEnv, issuer, audience } = request
  const data = new TextEncoder().encode(text)
  const unreadable = '!the encrypted text was changed or the key is different'

  const toHex = buffer =>
    Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('')
  const fromHex = value => {
    if (value.length % 2 || /[^0-9a-f]/i.test(value)) return null
    const digits = i => parseInt(value.slice(2 * i, 2 * i + 2), 16)
    return Uint8Array.from({ length: value.length / 2 }, (_, i) => digits(i))
  }
  const toBase64 = bytes => {
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }
    return btoa(binary)
  }
  const fromBase64 = value => {
    try {
      const binary = atob(value)
      // atob allows spaces and missing padding. Native programs do not.
      if (btoa(binary) !== value) return null
      return Uint8Array.from(binary, char => char.charCodeAt(0))
    } catch {
      return null
    }
  }
  // The web-safe alphabet has no padding. Accept exactly what toBase64Url makes.
  const toBase64Url = bytes =>
    toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const fromBase64Url = value => {
    if (/[^0-9a-z_-]/i.test(value)) return null
    const standard = value.replaceAll('-', '+').replaceAll('_', '/')
    return fromBase64(standard + '='.repeat((4 - (value.length % 4)) % 4))
  }
  const toText = bytes => {
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (!decoded.includes('\0')) return '=' + decoded
    } catch {
      // Bytes that are not text get the same reason as a NUL character.
    }
    return '!the decoded data is not UTF-8 text'
  }

  const secret = keyEnv ? env?.[keyEnv] : ''
  if (keyEnv && (typeof secret !== 'string' || !secret)) {
    return `!missing environment variable ${keyEnv}`
  }
  const macKey = (usage, hash = 'SHA-256') => {
    const bytes = new TextEncoder().encode(secret)
    return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash }, false, [usage])
  }
  // Services send a code as hex digits or as base64. The length tells them apart.
  const checkMac = async (hash, hexDigits) => {
    const code = expected.length === hexDigits ? fromHex(expected) : fromBase64(expected)
    if (!code) return '!the code is not valid base64'
    // Web Crypto compares the codes without giving hints through timing.
    return '=' + await crypto.subtle.verify('HMAC', await macKey('verify', hash), code, data)
  }

  // The size was checked, and only hex uses one of these lengths.
  const unwrap = value => [64, 128].includes(value.length) || (value.length === 88 && !value.endsWith('='))
    ? fromHex(value) : fromBase64Url(value.replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_'))
  const checkSignature = async () => {
    const [signature, wrapped] = [expected, issuer].map(unwrap)
    if (!signature || !wrapped) return '!the text is not valid base64'
    // The fixed start of the wrapper names the kind of key.
    if (wrapped.length !== 32 && toHex(wrapped.subarray(0, 12)) !== '302a300506032b6570032100') {
      return '!use an Ed25519 public key, as hex or base64'
    }
    const key = await crypto.subtle.importKey('raw', wrapped.slice(-32), { name: 'Ed25519' }, false, ['verify'])
    return '=' + await crypto.subtle.verify('Ed25519', key, signature, data)
  }

  // Each signing method for a token, with the kind of key it needs.
  const methods = {
    RS256: { kty: 'RSA', name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    ES256: { kty: 'EC', crv: 'P-256', name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' },
    EdDSA: { kty: 'OKP', crv: 'Ed25519', name: 'Ed25519' },
  }
  const toJson = bytes => {
    const decoded = bytes ? toText(bytes) : '!'
    try {
      const value = decoded[0] === '=' ? JSON.parse(decoded.slice(1)) : null
      return value && typeof value === 'object' && !Array.isArray(value) ? value : null
    } catch {
      return null
    }
  }
  // Copy only the public parts that this method needs, and check their size.
  const publicKey = async (key, method) => {
    const point = value => typeof value === 'string' && fromBase64Url(value)?.length === 32
    const { kty, crv } = method
    if (key.kty !== kty || (crv && key.crv !== crv)) return null
    let parts
    if (kty === 'RSA') {
      const n = typeof key.n === 'string' ? fromBase64Url(key.n) : null
      // Ask for 2,048 to 8,192 bits, counted from the first bit that is set.
      if (!n || n.length < 256 || n.length > 1024 || n[0] < (n.length === 256 ? 128 : 1)) return null
      parts = { kty, n: key.n, e: key.e }
    } else {
      if (!point(key.x) || (kty === 'EC' && !point(key.y))) return null
      parts = kty === 'EC' ? { kty, crv, x: key.x, y: key.y } : { kty, crv, x: key.x }
    }
    try {
      return await crypto.subtle.importKey('jwk', parts, method, false, ['verify'])
    } catch {
      return null
    }
  }
  const openToken = async () => {
    const damaged = '!the token is damaged'
    const parts = text.split('.')
    const [headerBytes, claimBytes, signature] = parts.map(fromBase64Url)
    const header = toJson(headerBytes)
    if (!header || !claimBytes || !signature) return damaged
    // The token names its method, so only accept methods with a public key. A
    // token marked "none" or signed with a shared secret stops here.
    if (typeof header.alg !== 'string' || !Object.hasOwn(methods, header.alg)) {
      return '!the token must be signed with RS256, ES256 or EdDSA'
    }
    // A header marked critical changes the rules in a way we do not know.
    if ('crit' in header) return '!the token needs a feature that is not supported'
    const method = methods[header.alg]
    const list = toJson(new TextEncoder().encode(expected))?.keys
    if (!Array.isArray(list)) return '!the key list must be JSON with a list named keys'
    const keys = []
    for (const key of list) {
      if (!key || typeof key !== 'object') continue
      if ('kid' in header && key.kid !== header.kid) continue
      if ('use' in key && key.use !== 'sig') continue
      if ('alg' in key && key.alg !== header.alg) continue
      const ready = await publicKey(key, method)
      if (ready) keys.push(ready)
    }
    if (!keys.length) return '!no key in the list matches the token'
    const signed = new TextEncoder().encode(parts[0] + '.' + parts[1])
    let trusted = false
    for (const key of keys) {
      trusted ||= await crypto.subtle.verify(method, key, signature, signed)
    }
    if (!trusted) return '!the token was changed or signed by someone else'
    const claims = toJson(claimBytes)
    if (!claims) return damaged
    if (claims.iss !== issuer) return '!the token came from a different issuer'
    if (claims.aud !== audience && !(Array.isArray(claims.aud) && claims.aud.includes(audience))) {
      return '!the token is for a different audience'
    }
    // Two clocks can differ a little, so allow one minute.
    const now = Math.floor(Date.now() / 1000)
    if (!Number.isFinite(claims.exp)) return '!the token has no end time'
    if (now >= claims.exp + 60) return '!the token has expired'
    if ('nbf' in claims && !(Number.isFinite(claims.nbf) && claims.nbf <= now + 60)) {
      return '!the token is not valid yet'
    }
    return toText(claimBytes)
  }
  const newToken = async () => {
    if (!Number.isFinite(toJson(data)?.exp)) {
      return '!write the claims as a JSON object with an exp number'
    }
    // A variable often holds the key on one line, with \n for each line break.
    const pem = /^-----BEGIN PRIVATE KEY-----([^-]*)-----END PRIVATE KEY-----$/
    const body = pem.exec(secret.replaceAll('\\n', '\n').trim())?.[1]
    const der = body ? fromBase64(body.replace(/\s+/g, '')) : null
    for (const [alg, method] of Object.entries(der ? methods : {})) {
      let key
      try {
        key = await crypto.subtle.importKey('pkcs8', der, method, false, ['sign'])
      } catch {
        continue
      }
      if (method.kty === 'RSA' && key.algorithm.modulusLength < 2048) break
      const header = { alg, typ: 'JWT', ...(expected && { kid: expected }) }
      const start = toBase64Url(new TextEncoder().encode(JSON.stringify(header)))
      const signed = start + '.' + toBase64Url(data)
      const code = await crypto.subtle.sign(method, key, new TextEncoder().encode(signed))
      return '=' + signed + '.' + toBase64Url(new Uint8Array(code))
    }
    return `!environment variable ${keyEnv} must hold a PKCS#8 private key in PEM`
  }

  try {
    switch (action) {
      case 'sha256Bytes':
        return '=' + toHex(await crypto.subtle.digest('SHA-256', fromHex(text)))
      case 'sha256':
        return '=' + toHex(await crypto.subtle.digest('SHA-256', data))
      case 'sha512':
        return '=' + toHex(await crypto.subtle.digest('SHA-512', data))
      case 'hmacSha256':
        return '=' + toHex(await crypto.subtle.sign('HMAC', await macKey('sign'), data))
      case 'verifyHmacSha256':
        return await checkMac('SHA-256', 64)
      case 'hmacSha1':
        return '=' + toHex(await crypto.subtle.sign('HMAC', await macKey('sign', 'SHA-1'), data))
      case 'verifyHmacSha1':
        return await checkMac('SHA-1', 40)
      case 'verifyEd25519':
        return await checkSignature()
      case 'signJwt':
        return await newToken()
      case 'verifyJwt':
        return await openToken()
      case 'encrypt':
      case 'decrypt': {
        const bytes = secret.length === 64 ? fromHex(secret) : fromBase64(secret)
        if (bytes?.length !== 32) {
          return `!environment variable ${keyEnv} must hold a 32-byte key in base64 or hex`
        }
        const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [action])
        if (action === 'encrypt') {
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
          const joined = new Uint8Array(iv.length + sealed.byteLength)
          joined.set(iv)
          joined.set(new Uint8Array(sealed), iv.length)
          return '=' + toBase64(joined)
        }
        const joined = fromBase64(text)
        if (!joined || joined.length < 12) return unreadable
        const iv = joined.subarray(0, 12)
        let opened
        try {
          opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, joined.subarray(12))
        } catch {
          return unreadable
        }
        return toText(opened)
      }
      case 'randomBytes':
        return '=' + toHex(crypto.getRandomValues(new Uint8Array(count)))
      case 'randomUuid':
        return '=' + crypto.randomUUID()
      case 'base64Encode':
        return '=' + toBase64(data)
      case 'base64Decode': {
        const bytes = fromBase64(text)
        return bytes ? toText(bytes) : '!the text is not valid base64'
      }
      case 'base64UrlEncode':
        return '=' + toBase64Url(data)
      case 'base64UrlDecode': {
        const bytes = fromBase64Url(text)
        return bytes ? toText(bytes) : '!the text is not valid base64url'
      }
      case 'hexEncode':
        return '=' + toHex(data)
      case 'hexDecode': {
        const bytes = fromHex(text)
        return bytes ? toText(bytes) : '!the text is not valid hex'
      }
    }
  } catch {
    // Fall through, since an error could describe the input.
  }
  return '!the crypto call failed'
}

// Run checked statements on a D1 binding. A reply starts with "=" for text
// or "!" for a reason. Reasons never repeat SQL, a value or a D1 message.
async function host_sql(request, env) {
  const maxBytes = 1024 * 1024
  const badValues = '!write the values as a JSON array of text, numbers, true, false or null'
  const badStatements = '!write the statements as a JSON array of objects with sql and params'
  const badControl = '!leave out BEGIN, COMMIT and ROLLBACK. transaction adds them for you'
  // One of these inside a list would end the transaction early.
  const control =
    /^(?:\s|--[^\n]*(?:\n|$)|\/\*[^]*?\*\/)*(?:begin|start|commit|end|rollback|abort|savepoint|release)(?![a-z])/i
  const database = env?.[request.binding]
  if (typeof database?.prepare !== 'function') return `!missing D1 binding ${request.binding}`
  let values
  try {
    values = JSON.parse(request.values)
  } catch {
    return request.action === 'transaction' ? badStatements : badValues
  }
  // Return the values for D1, or a reason.
  function check(values) {
    if (!Array.isArray(values)) return badValues
    for (const value of values) {
      if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
        return badValues
      }
      // JavaScript has already rounded a whole number this large.
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        return '!a whole number in the values is too large'
      }
    }
    return values.map(value => typeof value === 'boolean' ? Number(value) : value)
  }
  // D1 returns a BLOB as an array of bytes.
  function plain(value) {
    if (value instanceof ArrayBuffer) value = new Uint8Array(value)
    if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return value
    let binary = ''
    for (const byte of value) binary += String.fromCharCode(byte)
    return btoa(binary)
  }
  const object = row =>
    Object.fromEntries(Object.entries(row).map(([name, value]) => [name, plain(value)]))
  // Values travel beside the SQL. They never become part of its text.
  try {
    if (request.action === 'transaction') {
      if (!Array.isArray(values) || !values.length) return badStatements
      const batch = []
      for (const item of values) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) return badStatements
        const { sql, params = [], ...others } = item
        const empty = typeof sql !== 'string' || !sql.trim() || sql.includes('\0')
        if (empty || Object.keys(others).length) return badStatements
        if (control.test(sql)) return badControl
        const inputs = check(params)
        if (typeof inputs === 'string') return inputs
        batch.push([sql, inputs])
      }
      // D1 runs a batch as one transaction and undoes all of it on a failure.
      const done = await database.batch(
        batch.map(([sql, inputs]) => database.prepare(sql).bind(...inputs)),
      )
      return '=' + JSON.stringify(done.map(({ meta }) => meta.changes ?? 0))
    }
    const inputs = check(values)
    if (typeof inputs === 'string') return inputs
    const statement = database.prepare(request.sql).bind(...inputs)
    if (request.action === 'execute') {
      const { meta } = await statement.run()
      return `=${meta.changes ?? 0}`
    }
    let result
    if (request.action === 'queryOne') {
      const row = await statement.first()
      if (row === null) return '!no row matched'
      result = object(row)
    } else {
      result = (await statement.all()).results.map(object)
    }
    const text = JSON.stringify(result)
    if (new TextEncoder().encode(text).length > maxBytes) {
      return '!the reply exceeds 1 MiB. Add a LIMIT to the query'
    }
    return '=' + text
  } catch (error) {
    if (/wrong number of parameter bindings/i.test(error?.message ?? '')) {
      return '!give one value for each placeholder in the SQL'
    }
    return /constraint failed/i.test(error?.message ?? '')
      ? '!the change breaks a rule of the table'
      : '!the database rejected the statement'
  }
}

// Talk to MySQL through a Hyperdrive binding, at its own address, or to a REST
// gateway when that is set. A reply starts with "=" for text or "!" for a reason.
// Reasons never repeat SQL, a value or a message from the database.
async function host_mysql(request, env) {
  const rest = env?.[request.endpoint]
  if (typeof rest === 'string' && rest) return mysqlGateway(request, env)
  let hyperdrive = env?.[request.binding]
  if (typeof hyperdrive?.connect !== 'function') {
    const url = env?.[request.extra]
    if (typeof url !== 'string' || !url) return `!missing Hyperdrive binding ${request.binding}`
    if (!url.startsWith('mysql://')) return `!environment variable ${request.extra} must start with mysql://`
    hyperdrive = mysqlPlace(url)
    if (!hyperdrive) return `!environment variable ${request.extra} is not a valid database address`
    if (!hyperdrive.known) return `!environment variable ${request.extra} needs ssl-mode VERIFY_IDENTITY, REQUIRED or DISABLED`
  } else if (!/^mysql:/.test(hyperdrive.connectionString)) return `!${request.binding} must point to a MySQL database`
  let socket
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject('the database took too long to answer'), 30000)
  })
  // A string is a fixed reason. Anything else could hold private details.
  try {
    const statements = mysqlStatements(request)
    const opened = next => {
      socket = next
      socket.closed?.catch(() => {})
      return socket
    }
    opened(await hyperdrive.connect())
    return '=' + await Promise.race([mysqlRun(socket, hyperdrive, request.action, statements, opened), late])
  } catch (error) {
    return '!' + (typeof error === 'string' ? error : 'could not connect to the database')
  } finally {
    clearTimeout(timer)
    // Closing also undoes a transaction that did not finish.
    try { socket?.close()?.catch(() => {}) } catch {}
  }
}

// Read mysql://user:password@host:3306/database. Hyperdrive has its own safe
// path to the database. Without it, encrypt and check who answers.
function mysqlPlace(text) {
  try {
    const url = new URL(text)
    const [user, password, database] = [url.username, url.password, url.pathname.slice(1)].map(decodeURIComponent)
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const local = ['127.0.0.1', '::1', 'localhost'].includes(hostname)
    const mode = (url.searchParams.get('ssl-mode') ?? url.searchParams.get('sslmode') ?? (local ? 'DISABLED' : 'VERIFY_IDENTITY')).toUpperCase()
    if (!hostname) return null
    const secure = mode === 'DISABLED' ? null : { verify: mode === 'VERIFY_IDENTITY' }
    const at = { hostname, port: Number(url.port || 3306) }
    return {
      user, password, database, secure,
      known: ['DISABLED', 'REQUIRED', 'VERIFY_IDENTITY'].includes(mode),
      connect: async () => (await blastoConnect())(at, { secureTransport: secure ? 'starttls' : 'off', allowHalfOpen: false }),
    }
  } catch {
    return null
  }
}

const mysqlLimit = 1024 * 1024
const mysqlTooLarge = 'the reply exceeds 1 MiB. Add a LIMIT to the query'

// JSON.parse reads 1.0 as 1, but MySQL divides them differently. Wrap a number
// that was written as a decimal. Keep every digit of a large whole number.
function mysqlNumber(_, value, { source = '' } = {}) {
  if (typeof value !== 'number') return value
  if (Number.isInteger(value) && !/[.e]/i.test(source) && !Object.is(value, -0)) {
    if (Number.isSafeInteger(value) || !source) return value
    const whole = BigInt(source)
    if (whole >= -(2n ** 63n) && whole < 2n ** 64n) return whole
  }
  if (!Number.isFinite(value)) throw new Error('too large')
  return new Number(value)
}

// Check every statement before the first one runs.
function mysqlStatements({ action, sql, values }) {
  const badValues = 'write the values as a JSON array of text, numbers, true, false or null'
  const badStatements = 'write the statements as a JSON array of objects with sql, params and changes'
  let list
  try { list = JSON.parse(values, mysqlNumber) } catch { throw action === 'transaction' ? badStatements : badValues }
  if (action !== 'transaction') return [{ sql: mysqlFill(sql, list, badValues) }]
  if (!Array.isArray(list) || !list.length) throw badStatements
  return list.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw badStatements
    const { sql, params = [], changes, ...others } = item
    if (typeof sql !== 'string' || !sql.trim() || sql.includes('\0') || Object.keys(others).length) throw badStatements
    if ('changes' in item && !(Number.isSafeInteger(changes) && changes >= 0)) throw badStatements
    // One of these inside a list would end the transaction early.
    if (/^(?:\s|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[^]*?\*\/)*(?:begin|start|commit|end|rollback|abort|savepoint|release)(?![a-z])/i.test(sql)) {
      throw 'leave out BEGIN, COMMIT and ROLLBACK. transaction adds them for you'
    }
    return { sql: mysqlFill(sql, params, badValues, `statement ${index + 1}: `), changes }
  })
}

// Hyperdrive has no prepared statements, so write each value into the SQL. A
// placeholder counts only outside quotes and comments.
function mysqlFill(sql, values, badValues, place = '') {
  if (!Array.isArray(values)) throw badValues
  const written = values.map(value => {
    if (value === null) return 'NULL'
    if (typeof value === 'boolean') return value ? '1' : '0'
    if (value instanceof Number) {
      const digits = Object.is(+value, -0) ? '-0' : `${value}`
      return ` ${digits}${/e/.test(digits) ? '' : 'e0'}`
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      if (typeof value === 'bigint' ? value >= 2n ** 63n : !Number.isSafeInteger(value)) {
        throw 'a whole number in the values is too large'
      }
      return ` ${value}`
    }
    // Half of a character pair is not text.
    if (typeof value !== 'string' || !value.isWellFormed()) throw badValues
    // The meaning of a backslash depends on a server setting. Hex does not.
    if (/[\\\0]/.test(value)) {
      const hex = Array.from(new TextEncoder().encode(value), byte => byte.toString(16).padStart(2, '0'))
      return `_utf8mb4 x'${hex.join('')}'`
    }
    return `'${value.replaceAll("'", "''")}'`
  })
  if (!written.length) return sql
  let used = 0
  const parts = /'[^'\\]*(?:''[^'\\]*)*'|"[^"\\]*(?:""[^"\\]*)*"|`[^`]*`|--(?=\s|$)[^\n]*|#[^\n]*|\/\*[^]*?\*\/|\/\*|['"`?]/g
  const filled = sql.replace(parts, part => {
    if (part === '?') return written[used++] ?? '?'
    if (/^(?:['"`]|\/\*)$/.test(part)) throw 'send text with a backslash as a value, and close every quote and comment'
    return part
  })
  if (used !== written.length) throw `${place}give one value for each ? in the SQL`
  return filled
}

async function mysqlRun(socket, login, action, statements, opened) {
  let reader = socket.readable.getReader()
  let writer = socket.writable.getWriter()
  // Keep every character, even an invisible mark at the start.
  const text = bytes => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
  let data = new Uint8Array()
  let sequence = 0

  async function take(count) {
    while (data.length < count) {
      const { value, done } = await reader.read()
      if (done) throw new Error('closed')
      const joined = new Uint8Array(data.length + value.length)
      joined.set(data)
      joined.set(value, data.length)
      data = joined
    }
    const taken = data.subarray(0, count)
    data = data.subarray(count)
    return taken
  }
  // Every message has a length of three bytes and a counter.
  async function receive() {
    const head = await take(4)
    const length = head[0] | head[1] << 8 | head[2] << 16
    sequence = head[3] + 1
    if (length > 2 * mysqlLimit) throw mysqlTooLarge
    const packet = await take(length)
    if (packet[0] === 0xff) throw mysqlReason(packet)
    return packet
  }
  function send(...parts) {
    const body = parts.flatMap(part => part instanceof Uint8Array ? [part] : [Uint8Array.from(part)])
    const length = body.reduce((sum, part) => sum + part.length, 0)
    const packet = new Uint8Array(length + 4)
    packet.set([length, length >> 8, length >> 16, sequence])
    let at = 4
    for (const part of body) {
      packet.set(part, at)
      at += part.length
    }
    return writer.write(packet)
  }
  // Read a length, then that many bytes. Nothing means NULL.
  function cells(packet) {
    const view = new DataView(packet.buffer, packet.byteOffset, packet.length)
    let at = 0
    const length = () => {
      const first = packet[at++]
      if (first < 0xfb) return first
      if (first === 0xfb) return null
      const size = { 0xfc: 2, 0xfd: 3, 0xfe: 8 }[first]
      let total = 0
      for (let index = size - 1; index >= 0; index--) total = total * 256 + view.getUint8(at + index)
      at += size
      return total
    }
    const bytes = () => {
      const size = length()
      if (size === null) return null
      at += size
      return packet.subarray(at - size, at)
    }
    return { length, bytes, view, skip: count => { at += count }, at: () => at }
  }

  // Ask for encryption, then go on over the safe connection.
  async function protect(head) {
    // Anything sent before the safe connection could be forged.
    if (data.length) throw new Error('protocol')
    await send(head)
    sequence += 1
    reader.releaseLock()
    writer.releaseLock()
    const safe = opened(socket.startTls(login.secure))
    reader = safe.readable.getReader()
    writer = safe.writable.getWriter()
  }

  await mysqlLogin(receive, send, login, protect)
  // Return the change count and, for a query, the rows as JSON text.
  async function run(sql, wanted) {
    sequence = 0
    await send([3], new TextEncoder().encode(sql))
    const first = await receive()
    if (first[0] === 0) {
      const ok = cells(first)
      ok.skip(1)
      return { count: ok.length(), rows: [] }
    }
    const columns = []
    for (let left = cells(first).length(); left > 0; left--) {
      const column = cells(await receive())
      for (let skipped = 0; skipped < 4; skipped++) column.bytes()
      const name = text(column.bytes())
      column.bytes()
      const at = column.at() + 1
      columns.push({
        name,
        charset: column.view.getUint16(at, true),
        size: column.view.getUint32(at + 2, true),
        type: column.view.getUint8(at + 6),
      })
    }
    await receive()
    const rows = []
    let total = 2
    for (;;) {
      const packet = await receive()
      if (packet[0] === 0xfe && packet.length < 9) return { count: 0, rows }
      if (!wanted) continue
      const row = cells(packet)
      const fields = new Map()
      for (const column of columns) {
        const bytes = row.bytes()
        fields.set(column.name, bytes === null ? 'null' : mysqlCell(column, bytes, text))
      }
      const line = `{${[...fields].map(([name, value]) => `${JSON.stringify(name)}:${value}`).join(',')}}`
      total += new TextEncoder().encode(line).length + 1
      if (total > mysqlLimit) throw mysqlTooLarge
      rows.push(line)
      if (wanted === 1) return { count: 0, rows }
    }
  }

  async function answer() {
    if (action !== 'transaction') {
      const { count, rows } = await run(statements[0].sql, { query: Infinity, queryOne: 1 }[action])
      if (action === 'execute') return String(count)
      if (action === 'query') return `[${rows.join(',')}]`
      if (rows.length) return rows[0]
      throw 'no row matched'
    }
    const counts = []
    await run('START TRANSACTION')
    for (const [index, { sql, changes }] of statements.entries()) {
      try {
        const { count } = await run(sql)
        if (changes !== undefined && count !== changes) throw `changed ${count} rows instead of ${changes}`
        counts.push(count)
      } catch (error) {
        if (typeof error !== 'string') throw error
        await run('ROLLBACK').catch(() => {})
        throw `statement ${index + 1}: ${error}`
      }
    }
    await run('COMMIT')
    return JSON.stringify(counts)
  }
  try {
    const reply = await answer()
    // Say goodbye. The answer is already here, so ignore a failure.
    sequence = 0
    send([1]).catch(() => {})
    return reply
  } catch (error) {
    throw typeof error === 'string' ? error : 'the database call failed'
  }
}

async function mysqlLogin(receive, send, { user, password, database, secure }, protect) {
  const encode = text => new TextEncoder().encode(text)
  const hash = async (name, ...parts) =>
    new Uint8Array(await crypto.subtle.digest(name, Uint8Array.from(parts.flatMap(part => [...part]))))
  const mix = (left, right) => left.map((byte, index) => byte ^ right[index % right.length])
  const until = (packet, at) => {
    const end = packet.indexOf(0, at)
    return end === -1 ? packet.length : end
  }
  // Prove the password without sending it.
  async function proof(plugin, seed) {
    if (!password) return new Uint8Array()
    if (plugin === 'mysql_native_password') {
      const once = await hash('SHA-1', encode(password))
      return mix(once, await hash('SHA-1', seed, await hash('SHA-1', once)))
    }
    if (plugin !== 'caching_sha2_password') throw 'could not sign in. Check the user name, and use caching_sha2_password or mysql_native_password'
    const once = await hash('SHA-256', encode(password))
    return mix(once, await hash('SHA-256', await hash('SHA-256', once), seed))
  }
  const hello = await receive()
  if (hello[0] !== 10) throw new Error('protocol')
  let at = until(hello, 1) + 5
  const size = Math.max(13, hello[at + 16] - 8)
  const offers = hello[at + 9] | hello[at + 10] << 8
  let seed = Uint8Array.from([...hello.subarray(at, at + 8), ...hello.subarray(at + 27, at + 27 + size - 1)])
  at += 27 + size
  let plugin = new TextDecoder().decode(hello.subarray(at, until(hello, at)))
  // An unknown default is fine. The database asks for another method next.
  if (plugin !== 'mysql_native_password') plugin = 'caching_sha2_password'
  const answer = await proof(plugin, seed)
  // Report matching rows as changed, as native programs do. Never allow two
  // statements in one message.
  const flags = 1 | 2 | 4 | 0x200 | 0x2000 | 0x8000 | 0x80000 | (database && 8) | (secure && 0x800)
  const head = [flags, flags >> 8, flags >> 16, flags >> 24, 0, 0, 0, 1, 45, ...new Uint8Array(23)]
  if (secure) {
    if (!(offers & 0x800)) throw 'the database does not offer a safe connection, so nothing was sent'
    await protect(head)
  }
  await send(
    head, encode(user), [0, answer.length], answer, ...database ? [encode(database), [0]] : [], encode(plugin), [0],
  )
  for (;;) {
    const packet = await receive()
    if (packet[0] === 0) return
    if (packet[0] === 0xfe) {
      const end = until(packet, 1)
      plugin = new TextDecoder().decode(packet.subarray(1, end))
      seed = packet.slice(end + 1, end + 21)
      await send(await proof(plugin, seed))
    } else if (packet[0] === 1 && packet[1] === 4 && packet.length === 2) {
      // The database wants the password itself. An encrypted connection hides
      // it. Otherwise lock it with the public key of the database.
      if (secure) {
        await send(encode(password + '\0'))
        continue
      }
      await send([2])
      const pem = new TextDecoder().decode((await receive()).subarray(1))
      const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), c => c.charCodeAt(0))
      const key = await crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-1' }, false, ['encrypt'])
      const locked = mix(encode(password + '\0'), seed)
      await send(new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, locked)))
    } else if (packet[0] !== 1 || packet[1] !== 3) {
      throw new Error('protocol')
    }
  }
}

// Write one value as JSON. Keep every digit of a number.
function mysqlCell({ type, charset, size }, bytes, text) {
  const base64 = () => {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return JSON.stringify(btoa(binary))
  }
  const value = () => text(bytes)
  // Write no digits after the seconds, or three, or six, as native programs do.
  const moment = () => value().replace(' ', 'T').replace(/\.(\d+)$/, (_, digits) => {
    const part = digits.replace(/0+$/, '')
    return part && `.${part.padEnd(part.length > 3 ? 6 : 3, '0')}`
  })
  switch (type) {
    case 1:
      return size === 1 ? String(value() !== '0') : String(BigInt(value()))
    case 2: case 3: case 8: case 9: case 13:
      return String(BigInt(value()))
    case 4: case 5: {
      // A padded column starts with zeros, which JSON does not allow. Write
      // very large and very small numbers as native programs do.
      const number = Number(value())
      const distance = Math.abs(number)
      if (distance && (distance < 1e-5 || distance >= 1e16)) return number.toExponential()
      return `${Object.is(number, -0) ? '-0' : number}${Number.isInteger(number) ? '.0' : ''}`
    }
    case 7: case 10: case 12:
      // MySQL can save an empty date. Read it as null, as native programs do.
      // A date with only a part missing is not a real day.
      if (/^0000-00-00(?: 00:00:00(?:\.0+)?)?$/.test(value())) return 'null'
      if (/^0000|-00/.test(value())) break
      return JSON.stringify(moment())
    case 11:
      return JSON.stringify(value().replace(/^(-?)0(?=\d:)/, '$1').replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1'))
    case 16:
      return String(bytes.reduce((total, byte) => total * 256n + BigInt(byte), 0n))
    case 0: case 246: case 245: case 247: case 248:
      return JSON.stringify(value())
    case 15: case 249: case 250: case 251: case 252: case 253: case 254:
      return charset === 63 ? base64() : JSON.stringify(value())
  }
  throw 'a column has a type this module cannot read. Cast it to text in the query'
}

// A code is safe to show. The message beside it can quote names and values.
function mysqlReason(packet) {
  const code = packet[1] | packet[2] << 8
  const state = packet[3] === 35 ? String.fromCharCode(...packet.subarray(4, 9)) : ''
  if ([1022, 1048, 1062, 1169, 1216, 1217, 1364, 1451, 1452, 1586, 1830, 1834, 1859, 3819].includes(code)
    || (code === 4025 && state === '23000')) return 'the change breaks a rule of the table'
  if (state.startsWith('28')) return 'the database refused the user name or password'
  return /^[0-9A-Z]{5}$/.test(state)
    ? `the database rejected the statement with code ${state}`
    : 'the database rejected the statement'
}

async function mysqlGateway(request, env) {
  const maxBytes = 1024 * 1024
  const read = (name) => (typeof env?.[name] === 'string' ? env[name] : '')
  const endpoint = read(request.endpoint)
  if (!endpoint) return `!missing environment variable ${request.endpoint}`
  const extra = request.extra ? read(request.extra) : ''
  const base = endpoint.replace(/\/+$/, '')
  const local = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/.test(base)
  if (!(base.startsWith('https://') || local)) {
    return '!use an https address, or http on this computer for tests'
  }
  const headers = { 'User-Agent': 'blasto', Accept: 'application/json' }
  request.method = 'POST'
  request.path = '/sql'
  request.body = JSON.stringify({ action: request.action, query: request.sql, params: JSON.parse(request.values) })
  if (extra) headers['X-Blasto-Database'] = extra

  const url = request.path.startsWith('http://') || request.path.startsWith('https://')
    ? request.path
    : base + request.path
  const sends = request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH'
  try {
    const response = await fetch(url, {
      method: request.method,
      headers: { ...headers, ...(sends ? { 'Content-Type': 'application/json' } : {}) },
      body: sends ? request.body : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return `!HTTP ${response.status}`
    }
    const text = await response.text()
    if (text.length > maxBytes) return '!the reply exceeds 1 MiB'
    return text.includes('\0') ? '!the reply is not UTF-8 text' : '=' + (text || 'OK')
  } catch (error) {
    return error?.name === 'TimeoutError' ? '!MySQL took too long to answer' : '!the MySQL call failed'
  }
}

// Use the R2 binding of a Worker when it has one. If not, sign a request.
async function host_r2(call, env) {
  const own = env?.[call.binding]
  const bucket = typeof own === 'object' ? own : env?.R2
  if (typeof bucket?.get !== 'function') return host_sign(call.sign, env)
  try {
    if (call.action === 'put') {
      const { body, contentType, extra } = call.sign.request
      return await blastoRestStore(bucket, call.key, body, contentType ? [...extra, ['Content-Type', contentType]] : extra)
    }
    if (call.action === 'delete') {
      await bucket.delete(call.key)
      return '=OK'
    }
    const object = await bucket.get(call.key)
    if (!object) return '!no object is saved under this key'
    if (call.sign.request.bytes) {
      const file = await blastoRestBase64(object.body)
      return file === null ? '!the reply exceeds 16 MiB' : '=' + file
    }
    if (object.size > 1048576) {
      await object.body?.cancel()
      return '!the reply exceeds 1 MiB'
    }
    return '=' + (await object.text())
  } catch {
    return '!the R2 call failed'
  }
}

// Read one value with JSON.parse. The Rust side has checked the pointer.
async function host_json({ action, json, pointer, reasons }) {
  const [invalid, missing, large] = reasons
  let value
  try {
    value = JSON.parse(json)
  } catch {
    return action === 'validate' ? '=false' : '!' + invalid
  }
  if (action === 'validate') return '=true'
  for (const part of pointer.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    const holds = Array.isArray(value)
      ? /^(?:0|[1-9][0-9]*)$/.test(key)
      : typeof value === 'object' && value !== null
    if (!holds || !Object.hasOwn(value, key)) return '!' + missing
    value = value[key]
  }
  if (typeof value === 'string') {
    return value.includes('\0') ? '!the value is not plain text' : '=' + value
  }
  // JavaScript has already rounded a number this large.
  let rounded = false
  try {
    const text = JSON.stringify(value, (_, item) => {
      rounded ||= typeof item === 'number' && Math.abs(item) > Number.MAX_SAFE_INTEGER
      return item
    })
    return rounded ? '!' + large : '=' + text
  } catch {
    return '!' + invalid
  }
}

// Only Workers have this module, so load it when a program opens a connection.
let blastoOwn = null
const blastoOwnConnect = () => blastoOwn !== null
async function blastoConnect() {
  return blastoOwn ?? (await import('cloudflare:sockets')).connect
}

// A server outside Cloudflare brings its own way to open a connection. Pass
// connect from node.mjs once, before the first run.
export function useConnect(connect) {
  blastoOwn = connect
}
const hosts = { rest: host_rest, sign: host_sign, smtp: host_smtp, http: host_http, crypto: host_crypto, sql: host_sql, mysql: host_mysql, r2: host_r2, json: host_json }
const maxCalls = 20
const maxVisitCalls = 1000 // For one visitor who stays for a while.
const maxParts = 10000 // Parts of open replies, which are not new calls.
const maxRequest = 33554432 // Room for one upload on top of the printed text.

// Run the program and return what it printed. A call can only name the
// variables and bindings in env.
export async function run(program, args, env = {}, options = {}) {
  let output = ''
  await start(program, args, env, options, text => { output += text })
  return output.endsWith('\n') ? output.slice(0, -1) : output
}

// Send each line as soon as the program prints it.
export function stream(program, args, env = {}, options = {}) {
  const encoder = new TextEncoder()
  let stopped = false
  const run = { open: new Map() }
  // When the visitor leaves, stop at the next line or call. Some runtimes only
  // notice after one more line.
  const check = () => { if (stopped) throw new Error('The visitor left') }
  return new ReadableStream({
    start(controller) {
      const send = text => {
        check()
        controller.enqueue(encoder.encode(text))
      }
      start(program, args, env, options, send, check, run).then(
        () => stopped || controller.close(),
        error => stopped || controller.error(error),
      )
    },
    // Stop paying for a reply that nobody reads.
    cancel() {
      stopped = true
      closeAll(run)
    },
  })
}

function closeAll({ open }) {
  for (const reply of open.values()) reply.close()
}

function canPause() {
  return typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function'
}

async function start(program, args, env, { maxBytes = 4194304 }, print, check = () => {}, run = { open: new Map() }) {
  if (args.some(arg => arg.includes('\0'))) throw new Error('Invalid program input')
  const encoder = new TextEncoder()
  let size = 0
  let calls = 0
  let parts = 0
  const pause = canPause()
  // A visitor can stay all day if nothing has to be kept for a new start.
  const patient = run.visit && pause
  const send = text => {
    size += encoder.encode(text).length
    if (size > maxBytes + 1) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`)
    if (text) print(text)
  }
  const answer = async text => {
    check()
    const request = JSON.parse(text)
    // Reading on is not a new call to a service.
    if (request.shape === 'next' || request.shape === 'close') {
      if (parts++ === maxParts && !patient) throw new Error('Too many parts of a reply')
    } else if (calls++ === (patient ? maxVisitCalls : maxCalls)) throw new Error('Too many outside calls')
    const reply = await hosts[request.module](request, env, run)
    check()
    return reply.includes('\0') ? '!the reply is not text' : reply
  }
  try {
    await (pause ? paused : restarted)(program, args, maxBytes, send, answer)
  } finally {
    closeAll(run)
  }
}

// Pause the program at each call and continue with the reply. It writes a
// request after a random mark that it never sees as text, then reads stdin.
async function paused(program, args, maxBytes, send, answer) {
  const mark = crypto.randomUUID()
  const encoder = new TextEncoder()
  let line = ''
  let request = null
  let input = new Uint8Array(0)
  const print = text => {
    const lines = (line + text).split('\n')
    line = lines.pop()
    if (line.length > maxBytes + maxRequest) throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`)
    let ready = ''
    for (const item of lines) {
      // A Rust block can print text without a line break before a call.
      const at = item.indexOf(mark)
      ready += at === -1 ? item + '\n' : item.slice(0, at)
      if (at !== -1) request = item.slice(at + mark.length)
    }
    send(ready)
  }
  const { instance, exit, finish, memory } = wasi(program, args, [`BLASTO_HOST=${mark}`, 'BLASTO_PAUSE=1'], null, print, {
    fd_read: new WebAssembly.Suspending(async (fd, vectors, count, read) => {
      if (fd !== 0) return 8 // EBADF
      if (!input.length && request !== null) {
        const reply = encoder.encode(await answer(request))
        request = null
        const length = encoder.encode(`${reply.length}\n`)
        input = new Uint8Array(length.length + reply.length)
        input.set(length)
        input.set(reply, length.length)
      }
      const view = memory()
      let total = 0
      for (let i = 0; i < count; i++) {
        const part = input.subarray(0, view.getUint32(vectors + 8 * i + 4, true))
        new Uint8Array(view.buffer, view.getUint32(vectors + 8 * i, true), part.length).set(part)
        input = input.subarray(part.length)
        total += part.length
      }
      view.setUint32(read, total, true)
      return 0
    }),
  })
  try {
    await WebAssembly.promising(instance.exports._start)()
  } catch (error) {
    if (error !== exit) throw error
  }
  finish()
  send(line)
}

// Older runtimes cannot pause. Start the program again for each reply, with
// the same inputs, time and random bytes, and skip the text that already went out.
async function restarted(program, args, maxBytes, send, answer) {
  const mark = crypto.randomUUID()
  const clock = Object.assign([Date.now(), performance.now()], { random: [] })
  const variables = [`BLASTO_HOST=${mark}`]
  let sent = 0
  for (let calls = 0; ; calls++) {
    let output
    try {
      output = capture(program, args, maxBytes + maxRequest, variables, clock, { fd_read: () => 8 })
    } catch (error) {
      // What a program prints before it fails still counts.
      if (error.printed) send(error.printed.slice(sent))
      throw error
    }
    const at = output.indexOf(mark)
    if (at === -1) return send(output.slice(sent))
    send(output.slice(sent, at))
    sent = at
    // A variable ends at the first NUL, so never pass on part of a reply.
    variables.push(`BLASTO_HOST_${calls}=${await answer(output.slice(at + mark.length))}`)
  }
}
