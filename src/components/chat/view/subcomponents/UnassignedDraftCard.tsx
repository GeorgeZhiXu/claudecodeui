import { useTranslation } from 'react-i18next';

interface UnassignedDraftCardProps {
  content: string;
  onPlace: () => void;
  onDiscard: () => void;
}

/**
 * Shows a draft saved by an older version that only knew the project, not
 * the conversation. It is never attached to a conversation automatically:
 * the user inserts it into the composer they are looking at, or discards it.
 */
export default function UnassignedDraftCard({ content, onPlace, onDiscard }: UnassignedDraftCardProps) {
  const { t } = useTranslation('chat');

  return (
    <div
      className="mx-auto mb-2 max-w-[54.25rem] rounded-xl border border-dashed border-amber-500/40 bg-amber-500/[0.06] px-3 py-2"
      data-testid="unassigned-draft"
      role="region"
      aria-label={t('input.unassignedDraft.label', { defaultValue: 'Unassigned draft' })}
    >
      <div className="text-[11px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-400">
        {t('input.unassignedDraft.label', { defaultValue: 'Unassigned draft' })}
        <span className="normal-case text-muted-foreground">
          {' · '}
          {t('input.unassignedDraft.notice', {
            defaultValue: 'Saved before drafts were kept per conversation. It is not linked to this conversation.',
          })}
        </span>
      </div>
      <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-sm text-foreground/90">{content}</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onPlace}
          className="min-h-[36px] rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
        >
          {t('input.unassignedDraft.place', { defaultValue: 'Insert into this conversation' })}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          className="min-h-[36px] rounded-md px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
        >
          {t('input.unassignedDraft.discard', { defaultValue: 'Discard' })}
        </button>
      </div>
    </div>
  );
}
