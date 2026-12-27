/**
 * Just enough of the Postgres wire protocol for Prisma to connect and begin a
 * transaction, and then lose the server at a chosen moment. It answers no query.
 * With it the errors a test sees are Prisma's own, not ones written by hand.
 */
import net from "node:net"

/** "cut": the connection drops. "shutdown": Postgres says it is stopping (SQLSTATE 57P01) first. */
export type Loss = "cut" | "shutdown"

const SSL_REQUEST = 80877103
const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5)
  head.write(type)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}
const text = (s: string) => Buffer.from(`${s}\0`)
const ready = (inTransaction: boolean) => message("Z", Buffer.from(inTransaction ? "T" : "I"))
const WELCOME = Buffer.concat([
  message("R", Buffer.alloc(4)), // authentication ok
  message("S", Buffer.concat([text("server_version"), text("16.0")])),
  ready(false),
])
const SHUTDOWN = message(
  "E",
  Buffer.concat([
    ...["SFATAL", "VFATAL", "C57P01"].map((field) => text(field)),
    text("Mterminating connection due to administrator command"),
    Buffer.alloc(1),
  ]),
)

/** Resolves to the connection string and a close(). The loss comes with the first real query. */
export async function fakePostgres(loss: Loss) {
  const server = net.createServer((socket) => {
    let started = false
    let buffer = Buffer.alloc(0)
    socket.on("error", () => undefined)
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        // The first packets have no type byte; every later one does.
        const at = started ? 1 : 0
        if (buffer.length < at + 4) return
        const size = buffer.readInt32BE(at) + at
        if (buffer.length < size) return
        const packet = buffer.subarray(0, size)
        buffer = buffer.subarray(size)

        if (!started) {
          started = packet.readInt32BE(4) !== SSL_REQUEST
          socket.write(started ? WELCOME : "N")
          continue
        }
        const type = String.fromCharCode(packet[0]!)
        if (type === "Q") {
          // SET, BEGIN, ROLLBACK: sent as plain text by the engine itself.
          const begin = packet.includes("BEGIN")
          socket.write(Buffer.concat([message("C", text(begin ? "BEGIN" : "SET")), ready(begin)]))
        } else if (type === "P") {
          if (loss === "shutdown") socket.end(SHUTDOWN)
          else socket.destroy()
          return
        }
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as net.AddressInfo
  return {
    url: `postgresql://x:x@127.0.0.1:${port}/x?sslmode=disable&connection_limit=1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
