import { api } from '@/lib/api'
import { useData } from '@/lib/hooks'

export function SignatureWarning({ ids }: { ids: string[] }) {
  const { data: signed } = useData(async () => (await Promise.all(ids.map((id) => api['documents:isSigned'](id)))).some(Boolean), [ids.join()], false)
  if (!signed) return null
  return (
    <p role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
      Digital signiertes PDF: Durch das Ändern wird die Signatur ungültig.
    </p>
  )
}
