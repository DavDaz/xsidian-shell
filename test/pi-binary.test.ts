import { expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import pkg from '../package.json'
import { tempDirectory } from './temp-repo.ts'

// Pi loads parts of itself in ways a compiled program cannot follow, which only shows once it is compiled.
test(
  'the compiled program reaches Bedrock through Pi',
  async () => {
    const folder = tempDirectory()
    const binary = join(folder, 'pi-binary')
    const asked: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        asked.push(new URL(request.url).pathname)
        return Response.json({ message: 'refused by the fake Bedrock' }, { status: 403, headers: { 'x-amzn-errortype': 'AccessDeniedException' } })
      },
    })

    try {
      const flags = pkg.scripts.build.match(/--(no-)?compile-[a-z-]+/g)!
      const built = Bun.spawnSync([process.execPath, 'build', '--compile', ...flags, '--outfile', binary, join(import.meta.dir, 'pi-binary.ts')])
      expect(built.exitCode).toBe(0)

      const run = Bun.spawn([binary, folder, folder], {
        cwd: folder,
        env: {
          HOME: folder,
          PATH: process.env.PATH!,
          AWS_ACCESS_KEY_ID: 'none',
          AWS_SECRET_ACCESS_KEY: 'none',
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_ENDPOINT_URL_BEDROCK_RUNTIME: `http://localhost:${server.port}`,
          AWS_BEDROCK_FORCE_HTTP1: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const said = await new Response(run.stdout).text()

      expect(said).toContain('refused by the fake Bedrock')
      expect(asked[0]).toContain('/converse-stream')
    } finally {
      await server.stop(true)
      // It is as large as the program itself.
      rmSync(binary, { force: true })
    }
  },
  60_000,
)
