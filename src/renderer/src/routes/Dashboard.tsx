import { Link } from 'react-router'
import { AlertCircle, CalendarClock, CircleHelp, FileText, FolderArchive, Loader2 } from 'lucide-react'
import type { UpcomingDeadline } from '@shared/types'
import { CardSizeToggle, cardGridClass, useCardSize } from '@/components/CardSize'
import { DocumentCard } from '@/components/DocumentCard'
import { PageHeader } from '@/components/AppShell'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { useCategories, useData } from '@/lib/hooks'
import { deadlineTypeLabel, localToday } from '@shared/deadlines'
import { formatAmount, formatDate } from '@/lib/format'
import { pickAndImport } from '@/lib/import'

export function Dashboard() {
  const { data } = useData(() => api['dashboard:get']())
  const { label } = useCategories()
  const [cardSize, setCardSize] = useCardSize()

  const stats = [
    { label: 'Dokumente', value: data?.counts.total, icon: FileText, to: '/documents' },
    { label: 'In Verarbeitung', value: data?.counts.pending, icon: Loader2, to: '/documents' },
    { label: 'Zu prüfen', value: data?.counts.review, icon: CircleHelp, to: '/documents?status=review' },
    { label: 'Fehler', value: data?.counts.errors, icon: AlertCircle, to: '/documents?status=error' },
    { label: 'Physische Referenzen', value: data?.counts.references, icon: FolderArchive, to: '/references' }
  ]

  return (
    <>
      <PageHeader title="Übersicht" />
      <div className="space-y-6 px-8 py-6">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3">
          {stats.map(({ label: l, value, icon: Icon, to }) => (
            <Link key={l} to={to}>
              <Card className="gap-1 py-3 transition-shadow hover:shadow-md">
                <CardHeader className="flex flex-row items-center justify-between px-3">
                  <CardTitle className="text-sm font-medium text-muted-foreground">{l}</CardTitle>
                  <Icon className="size-4 text-muted-foreground" />
                </CardHeader>
                <CardContent className="px-3 text-xl font-semibold">{value ?? <Skeleton className="h-7 w-12" />}</CardContent>
              </Card>
            </Link>
          ))}
        </div>

        {data && data.deadlines.length > 0 && <Deadlines items={data.deadlines} />}

        <section>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Zuletzt hinzugefügt</h2>
            <div className="flex items-center gap-2">
              <Button variant="link" asChild>
                <Link to="/documents">Alle anzeigen</Link>
              </Button>
              <CardSizeToggle value={cardSize} onChange={setCardSize} />
            </div>
          </div>
          {data && data.recent.length === 0 ? (
            <Card className="items-center py-12 text-center">
              <CardContent className="space-y-3">
                <p className="text-muted-foreground">Noch keine Dokumente. Dateien ins Fenster ziehen oder in den Ordner „Eingang“ legen.</p>
                <Button onClick={() => void pickAndImport()}>Dokumente importieren</Button>
              </CardContent>
            </Card>
          ) : (
            <div className={cardGridClass[cardSize]}>
              {data?.recent.map((d) => <DocumentCard key={d.id} doc={d} size={cardSize} categoryLabel={label(d.category_id)} />)}
            </div>
          )}
        </section>
      </div>
    </>
  )
}

function Deadlines({ items }: { items: UpcomingDeadline[] }) {
  const today = localToday()
  return (
    <section>
      <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold">
        <CalendarClock className="size-5" /> Fällig in 30 Tagen
      </h2>
      <Card className="py-2">
        <CardContent className="divide-y px-0">
          {items.map((d) => (
            <Link key={d.id} to={`/documents/${d.document_id}`} className="flex items-center gap-4 px-4 py-2 text-sm hover:bg-muted/50">
              <span className={`w-24 shrink-0 tabular-nums ${d.action_date < today ? 'font-medium text-destructive' : ''}`}>
                {formatDate(d.action_date)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {d.description || deadlineTypeLabel(d.type)}
                <span className="text-muted-foreground"> · {d.document_title}</span>
              </span>
              {d.notice_days ? <span className="shrink-0 text-xs text-muted-foreground">Kündigung, Ende {formatDate(d.due_date)}</span> : null}
              {d.amount !== null && <span className="shrink-0 tabular-nums">{formatAmount(d.amount)}</span>}
            </Link>
          ))}
        </CardContent>
      </Card>
    </section>
  )
}
