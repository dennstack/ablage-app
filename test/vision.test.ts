import { afterEach, describe, expect, it, vi } from 'vitest'
import { visionOcr } from '../src/main/ocr/vision'

const looped = () => new Response('{"error":"prediction aborted, token repeat limit reached"}', { status: 500 })
const ok = () => new Response(JSON.stringify({ message: { content: ' Hallo ' } }))

function stubFetch(...responses: (() => Response)[]) {
  const temperatures: number[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    temperatures.push(JSON.parse(init.body as string).options.temperature)
    return responses.shift()!()
  })
  return temperatures
}

const run = () => visionOcr('http://ollama', 'm', new Uint8Array([1]))

describe('visionOcr', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('stays deterministic when the first attempt succeeds', async () => {
    const temperatures = stubFetch(ok)
    expect(await run()).toBe('Hallo')
    expect(temperatures).toEqual([0])
  })

  it('retries a repetition loop with a higher temperature', async () => {
    const temperatures = stubFetch(looped, ok)
    expect(await run()).toBe('Hallo')
    expect(temperatures).toEqual([0, 0.2])
  })

  it('gives up after three loops', async () => {
    const temperatures = stubFetch(looped, looped, looped)
    await expect(run()).rejects.toThrow('wiederholt sich')
    expect(temperatures).toHaveLength(3)
  })

  it('rejects truncated output', async () => {
    stubFetch(() => new Response(JSON.stringify({ message: { content: 'Hal' }, done_reason: 'length' })))
    await expect(run()).rejects.toThrow('unvollständig')
  })

  it('requests a context large enough for dense pages', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ok())
    vi.stubGlobal('fetch', fetchMock)
    await run()
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string).options.num_ctx).toBe(8192)
  })

  it('does not retry other errors', async () => {
    const temperatures = stubFetch(() => new Response('model not found', { status: 404 }))
    await expect(run()).rejects.toThrow('Status 404')
    expect(temperatures).toHaveLength(1)
  })
})
