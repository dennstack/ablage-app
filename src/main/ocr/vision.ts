const PROMPT =
  'Transkribiere den gesamten Text dieses Dokumentenscans wortgetreu und in Lesereihenfolge. ' +
  'Behalte Zeilenumbrüche bei. Gib ausschließlich den erkannten Text zurück, ohne Kommentare oder Formatierung.'

/** Greedy decoding can loop on some pages; Ollama then aborts. Slight randomness breaks the loop. */
const ATTEMPTS = [{ temperature: 0 }, { temperature: 0.2, seed: 1 }, { temperature: 0.4, seed: 2 }]
const REPEAT_ERROR = 'token repeat limit'
/** A page image takes about 3000 tokens; Ollama's default of 4096 leaves too little for dense text. */
const NUM_CTX = 8192

export async function visionOcr(url: string, model: string, png: Uint8Array, signal?: AbortSignal): Promise<string> {
  const messages = [{ role: 'user', content: PROMPT, images: [Buffer.from(png).toString('base64')] }]
  for (const [i, options] of ATTEMPTS.entries()) {
    const res = await ollamaFetch(url, '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: false, options: { ...options, num_ctx: NUM_CTX }, messages }),
      signal: signal ?? AbortSignal.timeout(300_000)
    })
    if (res.ok) {
      const body = (await res.json()) as { message?: { content?: string }; done_reason?: string }
      if (body.done_reason === 'length') throw new Error('Texterkennung unvollständig: Die Seite enthält zu viel Text für das Vision-Modell')
      return body.message?.content?.trim() ?? ''
    }
    const error = await res.text()
    if (!error.includes(REPEAT_ERROR)) throw new Error(`Ollama Vision antwortete mit Status ${res.status}: ${error}`)
    console.warn(`vision OCR repeated itself (attempt ${i + 1}/${ATTEMPTS.length})`)
  }
  throw new Error('Texterkennung abgebrochen: Das Vision-Modell wiederholt sich auf dieser Seite')
}

/** fetch() against Ollama with a readable error when the server is unreachable. */
export async function ollamaFetch(base: string, path: string, init?: RequestInit): Promise<Response> {
  const url = `${base.replace(/\/$/, '')}${path}`
  try {
    return await fetch(url, init)
  } catch (err) {
    const cause = (err as { cause?: { message?: string; code?: string } }).cause
    if ((err as Error).name === 'TimeoutError') throw new Error(`Zeitüberschreitung bei Ollama (${base})`)
    throw new Error(`Ollama nicht erreichbar (${base}): ${cause?.code ?? cause?.message ?? (err as Error).message}`)
  }
}
