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
  if (request.jsonEnv?.length) {
    let data
    try { data = bodyText ? JSON.parse(bodyText) : {} } catch { return '!write the body as JSON text' }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return '!write the body as a JSON object'
    for (const [name, key] of request.jsonEnv) {
      const secret = env?.[key]
      if (typeof secret !== 'string' || !secret) return `!missing environment variable ${key}`
      data[name] = secret
    }
    bodyText = JSON.stringify(data)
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
  const sent = request.bodyBase64
    ? Uint8Array.from(atob(request.bodyBase64), c => c.charCodeAt(0))
    : bodyText || undefined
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
      const response = await fetch(url.href, { method, headers, body, redirect: 'manual', signal })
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
      if (size > maxBytes) return problem(`the reply exceeds ${maxBytes / 1048576} MiB`)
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

const hosts = { http: host_http }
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
