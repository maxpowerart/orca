import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

async function reportInterruptedLoreCopies(): Promise<void> {
  const names = await (window.api.lore?.takeInterrupted() ?? Promise.resolve([])).catch(() => [])
  if (names.length > 0) {
    toast.info(
      translate(
        'lore.interrupted',
        'Orca closed before these Lore copies were finished, and cleared them: {{names}}. Create them again.',
        { names: names.join(', ') }
      ),
      { duration: 20_000 }
    )
  }
}

/** A restart in the middle of a copy leaves no row, so say what happened to it. */
export function useInterruptedLoreCopiesNotice(ready: boolean): void {
  useEffect(() => {
    if (ready) {
      void reportInterruptedLoreCopies()
    }
  }, [ready])
}
