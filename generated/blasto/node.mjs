// Open a connection from Node.js in the way that Cloudflare Workers do.
import net from 'node:net'
import { Duplex } from 'node:stream'
import tls from 'node:tls'

export function connect({ hostname, port }, { secureTransport = 'off' } = {}) {
  const host = hostname.replace(/^\[|\]$/g, '')
  return secureTransport === 'on'
    ? wrap(secure(host, { host, port }), 'secureConnect')
    : wrap(net.connect({ host, port }), 'connect', secureTransport === 'starttls' && host)
}

// Check the certificate and its name unless the program says otherwise.
function secure(host, options) {
  return tls.connect({ ...options, servername: net.isIP(host) ? '' : host, checkServerIdentity: (_, certificate) => tls.checkServerIdentity(host, certificate) })
}

function wrap(socket, ready, upgrade) {
  const { readable, writable } = Duplex.toWeb(socket)
  const opened = new Promise((done, fail) => {
    socket.once(ready, () => done({}))
    socket.once('close', () => fail(new Error('could not connect')))
  })
  const closed = new Promise((done, fail) => {
    let problem
    socket.once('error', error => { problem = error })
    socket.once('close', () => problem ? fail(problem) : done())
  })
  // The caller may only read and write, so nobody has to handle these.
  opened.catch(() => {})
  closed.catch(() => {})
  return {
    readable,
    writable,
    opened,
    closed,
    async close() { socket.destroy() },
    startTls({ verify = true } = {}) {
      if (!upgrade) throw new Error('this connection cannot become secure')
      return wrap(secure(upgrade, { socket, rejectUnauthorized: verify }), 'secureConnect')
    },
  }
}
