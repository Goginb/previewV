import net from 'node:net'

export type CerebroQuery = (sql: string, ...params: unknown[]) => Promise<unknown[][]>
interface ClientSession { url: string; token: string }
const CONNECTION_ERROR = 'Откройте Cerebro и войдите в аккаунт, затем повторите импорт ТЗ.'

/** The native client hands over its current session. No login/logout or stored password. */
export function readCerebroSession(port = 51051): Promise<ClientSession> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    let data = Buffer.alloc(0)
    let settled = false
    const fail = () => { if (settled) return; settled = true; socket.destroy(); reject(new Error(CONNECTION_ERROR)) }
    socket.setTimeout(5000)
    socket.once('connect', () => {
      const request = Buffer.alloc(16)
      request.writeUInt32LE(0xEEEEFF01, 0); request.writeUInt32LE(8, 4)
      request.writeUInt32LE(3, 8); request.writeUInt32LE(6, 12)
      socket.write(request)
    })
    socket.on('data', chunk => {
      if (settled) return
      data = Buffer.concat([data, chunk])
      if (data.length > 1048576) return fail()
      if (data.length < 8) return
      const length = data.readUInt32LE(4)
      if (data.readUInt32LE(0) !== 0xEEEEFF01 || length < 12 || length > 1048568) return fail()
      if (data.length < length + 8) return
      try {
        const token = data.readBigUInt64LE(8).toString()
        const textLength = data.readUInt32LE(16)
        if (token === '0' || textLength > length - 12) return fail()
        const settings = JSON.parse(data.subarray(20, 20 + textLength).toString('utf8').replace(/\0+$/, ''))
        const url = new URL(settings.primary)
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return fail()
        settled = true; socket.destroy(); resolve({ url: url.href, token })
      } catch { fail() }
    })
    socket.once('error', fail); socket.once('timeout', fail)
    socket.once('end', () => { if (!settled) fail() })
  })
}

export function createCerebroQuery(session: ClientSession, request: typeof fetch = fetch): CerebroQuery {
  let id = 0
  return async (sql, ...params) => {
    try {
      const response = await request(session.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Accept: 'application/json-rpc', 'Cache-Control': 'no-store', Cookie: 'token=' + session.token,
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'queryMulti', params: [sql, ...params], id: ++id }),
      })
      if (!response.ok) throw new Error()
      const reply = await response.json() as { error?: unknown; result?: Array<{ rows?: unknown[][] }> }
      if (reply.error || !Array.isArray(reply.result?.[0]?.rows)) throw new Error()
      return reply.result![0].rows!
    } catch {
      // Do not expose session tokens, SQL parameters or server errors to the renderer/logs.
      throw new Error('Не удалось прочитать ТЗ из Cerebro. Проверьте подключение и права доступа.')
    }
  }
}
export async function connectToCerebro(): Promise<CerebroQuery> {
  return createCerebroQuery(await readCerebroSession())
}
