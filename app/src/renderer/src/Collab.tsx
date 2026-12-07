// Collaboration panels: comments of the active note, mentions of the current user, and the "following" indicator.
import { EditorView } from '@codemirror/view'
import { AtSign, MessageSquare, X } from 'lucide'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { AppCtx, Command, SidePanel } from './appContext'
import { commentUi, startComment, subscribeCommentUi, updateCommentUi } from './collabEditor'
import { addThread, type Placed, removeReply, removeThread, reply, setResolved, threads } from './comments'
import { confirmDialog } from './ConfirmDialog'
import { AvatarImg } from './Explorer'
import { stopFollow, useFollow } from './follow'
import { Icon } from './Icon'
import { filterPeople, knownPeople, mentionItems, mentionText, type Person, setMentionOpener, setUnread, subscribeUnread, typedMention, unread } from './mentions'
import { useDocVersion } from './useDoc'
import { docKind } from './vault'
import './collab.css'
import { LOCALE, tx } from './i18n.ts'

const when = (at: number) => new Date(at).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function collabCommands(ctx: AppCtx): Command[] {
  return [
    { id: 'comment', label: tx('Комментировать'), hotkey: 'Mod+Alt+M', run: () => void (ctx.activeEditor() && startComment(ctx.activeEditor()!)) },
    { id: 'comments', label: tx('Показать комментарии'), run: () => ctx.showRight('comments') },
    { id: 'mentions', label: tx('Показать упоминания'), run: () => ctx.showRight('mentions') },
  ]
}

/** «Комментарии» and «Упоминания» sidebar tabs (right side by default). */
export function collabPanels(ctx: AppCtx): SidePanel[] {
  commentUi.reveal = () => ctx.showRight('comments')
  setMentionOpener((id, line) => ctx.openNote(id, line))
  const n = unread().length
  return [
    { id: 'comments', side: 'right', title: tx('Комментарии'), icon: MessageSquare, render: () => <CommentsPanel ctx={ctx} /> },
    { id: 'mentions', side: 'right', title: n ? tx("Упоминания ({0})", n) : tx('Упоминания'), icon: AtSign, render: () => <MentionsPanel ctx={ctx} /> },
  ]
}

// ---------- comments ----------

function CommentsPanel({ ctx }: { ctx: AppCtx }) {
  const file = ctx.activeFile
  const doc = file && docKind(file.path) === 'note' ? ctx.vault.doc(file.id) : undefined
  if (!doc) return <div className="panel muted">{tx("Откройте заметку")}</div>
  return <Threads ctx={ctx} doc={doc} />
}

function Threads({ ctx, doc }: { ctx: AppCtx; doc: Y.Doc }) {
  useDocVersion(doc)
  useSyncExternalStore(subscribeCommentUi, () => commentUi.version)
  const me = ctx.userName
  const color = (ctx.vault.client.awareness.getLocalState()?.user as Person | undefined)?.color ?? ''
  const canEdit = !ctx.vault.client.readOnly
  const people = knownPeople(ctx.vault.meta, ctx.vault.peers(), [doc], me)
  const draft = commentUi.draft?.doc === doc ? commentUi.draft : null
  const list = threads(doc)
  const panel = useRef<HTMLDivElement>(null)
  const focused = commentUi.focused
  useEffect(() => {
    if (focused) panel.current?.querySelector(`[data-thread="${CSS.escape(focused)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [focused])

  const jump = (t: Placed) => {
    updateCommentUi({ focused: t.id })
    const view = ctx.activeEditor()
    if (!view || !t.range || t.range.to > view.state.doc.length) return
    view.dispatch({ selection: { anchor: t.range.from, head: t.range.to }, effects: EditorView.scrollIntoView(t.range.from, { y: 'center' }) })
    view.focus()
  }

  return (
    <div className="panel comments" ref={panel}>
      {draft && canEdit && (
        <div className="comment focused">
          <div className="comment-quote">{draft.quote}</div>
          <MentionInput
            autoFocus
            people={people}
            avatarOf={(name) => ctx.vault.avatarOf(name)}
            placeholder={tx("Комментарий… (@ — упомянуть, Enter — отправить)")}
            onSubmit={(text) => {
              const id = addThread(doc, draft, { author: me, color }, text)
              updateCommentUi({ draft: null, focused: id })
            }}
            onCancel={() => updateCommentUi({ draft: null })}
          />
        </div>
      )}
      {!list.length && !draft && <div className="muted">{tx("Комментариев нет. Выделите текст и нажмите «Комментировать» (Ctrl+Alt+M).")}</div>}
      {list.map((t) => (
        <div
          key={t.id}
          data-thread={t.id}
          className={`comment${t.resolved ? ' resolved' : ''}${focused === t.id ? ' focused' : ''}`}
          onClick={() => jump(t)}
        >
          <div className={`comment-quote${t.range ? '' : ' gone'}`}>{t.range ? t.quote : tx("текст удалён: {0}", t.quote)}</div>
          <Post author={t.author} color={t.color} at={t.at} text={t.text} />
          {t.replies.map((r) => (
            <Post key={`${r.author}${r.at}`} {...r} color={people.find((p) => p.name === r.author)?.color ?? (r.author === me ? color : t.color)} onDelete={canEdit && r.author === me ? () => removeReply(doc, t.id, r, me) : undefined} />
          ))}
          {canEdit && (
            <div className="comment-actions" onClick={(e) => e.stopPropagation()}>
              {!t.resolved && <MentionInput people={people} avatarOf={(name) => ctx.vault.avatarOf(name)} placeholder={tx("Ответить…")} onSubmit={(text) => reply(doc, t.id, me, text)} />}
              <button onClick={() => setResolved(doc, t.id, !t.resolved)}>{t.resolved ? tx('Открыть снова') : tx('Решено')}</button>
              {t.author === me && (
                <button
                  onClick={() =>
                    void confirmDialog({
                      title: tx('Удалить обсуждение?'),
                      message: tx('Удалить обсуждение целиком?'),
                      confirmLabel: tx('Удалить'),
                      danger: true,
                    }).then((ok) => ok && removeThread(doc, t.id, me))
                  }
                >
                  {tx("Удалить")}
                </button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

function Post({ author, color, at, text, onDelete }: { author: string; color: string; at: number; text: string; onDelete?: () => void }) {
  return (
    <div className="comment-post">
      <div className="comment-head">
        <span className="comment-author" style={{ color }}>{author}</span>
        <span className="muted">{when(at)}</span>
        {onDelete && (
          <button className="comment-delete" title={tx("Удалить ответ")} aria-label={tx("Удалить ответ")} onClick={(e) => (e.stopPropagation(), onDelete())}><Icon icon={X} size={13} /></button>
        )}
      </div>
      <div className="comment-text">{text}</div>
    </div>
  )
}

/** A text box that offers people after `@`. Enter sends (Shift+Enter: new line), Esc cancels. */
function MentionInput({ people, avatarOf, placeholder, autoFocus, onSubmit, onCancel }: { people: Person[]; avatarOf?: (name: string) => string | undefined; placeholder: string; autoFocus?: boolean; onSubmit: (text: string) => void; onCancel?: () => void }) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null)
  const typed = typedMention(text.slice(0, caret))
  const options = typed ? filterPeople(people, typed.query).slice(0, 6) : []
  const pick = (p: Person) => {
    const before = `${text.slice(0, typed!.from)}${mentionText(p.name)} `
    setText(before + text.slice(caret))
    setCaret(before.length)
    requestAnimationFrame(() => (box.current?.focus(), box.current?.setSelectionRange(before.length, before.length)))
  }
  return (
    <div className="mention-input" onClick={(e) => e.stopPropagation()}>
      <textarea
        ref={box}
        rows={2}
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={text}
        onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart))}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel?.()
          if (e.key !== 'Enter' || e.shiftKey) return
          e.preventDefault()
          if (options.length) return pick(options[0])
          if (!text.trim()) return
          onSubmit(text.trim())
          setText('')
        }}
      />
      {options.length > 0 && (
        <div className="mention-options">
          {options.map((p) => (
            <div key={p.name} onMouseDown={(e) => (e.preventDefault(), pick(p))}>
              <AvatarImg name={p.name} color={p.color} picture={avatarOf?.(p.name)} /> {p.name}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------- mentions ----------

function MentionsPanel({ ctx }: { ctx: AppCtx }) {
  const unreadKeys = useSyncExternalStore(subscribeUnread, unread)
  const items = ctx.vault
    .list()
    .flatMap((n) => {
      const doc = ctx.vault.doc(n.id)
      return doc ? mentionItems(n.id, doc, ctx.userName, ctx.vault.lastEdit(n.id)?.at).map((i) => ({ ...i, path: n.path })) : []
    })
    .sort((a, b) => b.at - a.at)
  return (
    <div className="panel mentions">
      {!items.length && <div className="muted">{tx("Вас пока нигде не упомянули. Упомянуть: ")}{mentionText(ctx.userName)}</div>}
      {unreadKeys.length > 0 && <button className="mentions-read-all" onClick={() => setUnread([])}>{tx("Отметить всё прочитанным")}</button>}
      {items.map((i) => (
        <div
          key={i.key}
          className={`result mention${unreadKeys.includes(i.key) ? ' unread' : ''}`}
          onClick={() => {
            setUnread(unreadKeys.filter((k) => k !== i.key))
            ctx.openNote(i.docId, i.line)
          }}
        >
          <div className="result-title">
            {i.path.replace(/\.md$/, '')}
            <span className="muted"> · {i.inComment ? tx("комментарий {0}", i.author) : tx('в тексте')}{i.at ? `, ${when(i.at)}` : ''}</span>
          </div>
          <div className="result-line">{i.snippet}</div>
        </div>
      ))}
    </div>
  )
}

// ---------- following ----------

/** Status bar: «Вы следите за …» while following a colleague (a click stops); also drives following. */
export function FollowIndicator({ ctx }: { ctx: AppCtx }) {
  const id = useFollow(ctx)
  const peer = id === null ? undefined : ctx.vault.peers().find((p) => p.clientId === id)
  if (!peer) return null
  return (
    <button className="follow-indicator" title={tx("Перестать следить (Esc)")} onClick={stopFollow}>
      {peer.picture ? (
        <AvatarImg name={peer.name} color={peer.color} picture={peer.picture} className="avatar-mini" />
      ) : (
        <span className="follow-dot" style={{ background: peer.color }} />
      )}
      {tx("Вы следите за ")}{peer.name}
    </button>
  )
}
