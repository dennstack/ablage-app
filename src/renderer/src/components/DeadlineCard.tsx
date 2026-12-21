import { type FormEvent, useState } from 'react'
import { toast } from 'sonner'
import { Pencil, Plus, X } from 'lucide-react'
import { amountInput, parseAmount } from '@shared/amount'
import { actionDate, deadlineTypes, deadlineTypeLabel, editDeadline, localToday, MAX_NOTICE_DAYS } from '@shared/deadlines'
import type { Deadline, DeadlineFields } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorMessage } from '@/lib/api'
import { formatAmount, formatDate } from '@/lib/format'

interface Props {
  deadlines: Deadline[]
  onSave: (deadlines: Deadline[]) => Promise<unknown>
}

export function DeadlineCard({ deadlines, onSave }: Props) {
  /** Deadline id, `new`, or null while no form is open. */
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async (next: Deadline[], msg: string): Promise<boolean> => {
    setSaving(true)
    try {
      await onSave(next)
      toast.success(msg)
      return true
    } catch (err) {
      toast.error(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const submit = async (fields: DeadlineFields, before?: Deadline): Promise<void> => {
    const edited = editDeadline(before ?? null, fields)
    const next = before ? deadlines.map((x) => (x.id === before.id ? edited : x)) : [...deadlines, edited]
    if (await save(next, before ? 'Frist geändert' : 'Frist hinzugefügt')) setEditing(null)
  }

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex flex-row items-center justify-between px-4">
        <CardTitle>Fristen</CardTitle>
        {editing !== 'new' && (
          <Button variant="ghost" size="sm" onClick={() => setEditing('new')}>
            <Plus /> Frist hinzufügen
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2 px-4">
        {deadlines.length === 0 && editing !== 'new' && <p className="text-sm text-muted-foreground">Keine Fristen.</p>}
        {deadlines.map((d) =>
          editing === d.id ? (
            <DeadlineForm key={d.id} deadline={d} saving={saving} onSubmit={(f) => submit(f, d)} onCancel={() => setEditing(null)} />
          ) : (
            <DeadlineRow
              key={d.id}
              deadline={d}
              disabled={saving}
              onEdit={() => setEditing(d.id)}
              onToggle={() =>
                void save(
                  deadlines.map((x) => (x.id === d.id ? { ...x, done: !x.done } : x)),
                  d.done ? 'Wieder offen' : 'Erledigt'
                )
              }
              onRemove={() =>
                void save(
                  deadlines.filter((x) => x.id !== d.id),
                  'Frist entfernt'
                )
              }
            />
          )
        )}
        {editing === 'new' && <DeadlineForm saving={saving} onSubmit={(f) => submit(f)} onCancel={() => setEditing(null)} />}
      </CardContent>
    </Card>
  )
}

function DeadlineRow({ deadline: d, disabled, onEdit, onToggle, onRemove }: { deadline: Deadline; disabled: boolean; onEdit: () => void; onToggle: () => void; onRemove: () => void }) {
  const actBy = actionDate(d)
  const overdue = !d.done && !!actBy && actBy < localToday()
  const label = deadlineTypeLabel(d.type)
  return (
    <div className="flex items-start gap-2 text-sm">
      <input type="checkbox" checked={d.done} disabled={disabled} onChange={onToggle} className="mt-1 size-4 accent-primary" title="Erledigt" />
      <div className={`min-w-0 flex-1 ${d.done ? 'text-muted-foreground line-through' : ''}`}>
        <div className="flex gap-2">
          <span className={`tabular-nums ${overdue ? 'font-medium text-destructive' : ''}`}>{formatDate(d.due_date)}</span>
          <span className="truncate">{d.description || label}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          {[
            label,
            d.notice_days ? `${d.notice_days} Tage Kündigungsfrist${actBy ? `, kündigen bis ${formatDate(actBy)}` : ''}` : null,
            d.amount !== null ? formatAmount(d.amount) : null
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      <Button variant="ghost" size="icon" className="size-7" disabled={disabled} onClick={onEdit} title="Frist bearbeiten">
        <Pencil />
      </Button>
      <Button variant="ghost" size="icon" className="size-7" disabled={disabled} onClick={onRemove} title="Frist entfernen">
        <X />
      </Button>
    </div>
  )
}

function DeadlineForm({ deadline: d, saving, onSubmit, onCancel }: { deadline?: Deadline; saving: boolean; onSubmit: (f: DeadlineFields) => Promise<void>; onCancel: () => void }) {
  const [description, setDescription] = useState(d?.description ?? '')
  const [type, setType] = useState(d?.type ?? 'frist')
  const [dueDate, setDueDate] = useState(d?.due_date ?? '')
  const [amount, setAmount] = useState(amountInput(d?.amount ?? null))
  const [notice, setNotice] = useState(d?.notice_days ? String(d.notice_days) : '')
  // the classifier may have named a type of its own
  const types = type in deadlineTypes ? Object.keys(deadlineTypes) : [type, ...Object.keys(deadlineTypes)]

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (saving) return
    let value: number | null
    try {
      value = parseAmount(amount)
    } catch (err) {
      toast.error(errorMessage(err))
      return
    }
    await onSubmit({ description: description.trim(), type, due_date: dueDate, amount: value, notice_days: Number(notice) || null })
  }

  return (
    <form
      aria-label={d ? 'Frist bearbeiten' : 'Neue Frist'}
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        // key events of the open type menu bubble here through its portal
        if (e.key !== 'Escape' || !e.currentTarget.contains(e.target as Node)) return
        e.preventDefault()
        onCancel()
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="deadline-description">Beschreibung</Label>
        <Input id="deadline-description" autoFocus value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="deadline-type">Art</Label>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger id="deadline-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {types.filter(Boolean).map((t) => (
                <SelectItem key={t} value={t}>
                  {deadlineTypeLabel(t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="deadline-due">{notice ? 'Vertragsende' : 'Fällig am'}</Label>
          <Input id="deadline-due" type="date" required min="1900-01-01" max="2999-12-31" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="deadline-amount">Betrag (€)</Label>
          <Input id="deadline-amount" inputMode="decimal" placeholder="0,00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="deadline-notice">Kündigungsfrist (Tage)</Label>
          <Input id="deadline-notice" type="number" min={0} max={MAX_NOTICE_DAYS} step={1} value={notice} onChange={(e) => setNotice(e.target.value)} />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {d ? 'Übernehmen' : 'Hinzufügen'}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  )
}
