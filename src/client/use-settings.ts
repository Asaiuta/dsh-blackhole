/** Preserve independent drafts across refreshes; serialize writes to host-wide state. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModeState } from '../routes.ts'
import type { ModePreview } from '../preview.ts'
import { request } from './api.ts'
import { draftMemorySettings, draftSettings, memorySettingsDraft, settingsDraft } from './settings-form.ts'
import type { MemoryDraft, SettingsDraft } from './settings-form.ts'

async function call(leaf: string, init?: RequestInit): Promise<ModeState> {
  const record = await request<{ state?: ModeState }>(leaf, init)
  if (record.state === undefined) throw new Error('未收到压缩设置，请重试')
  return record.state
}

const post = (leaf: string, body: unknown, signal: AbortSignal): Promise<ModeState> => call(leaf, {
  method: 'POST', body: JSON.stringify(body), signal,
})

const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

export function useSettings() {
  const [state, setState] = useState<ModeState | null>(null)
  const [draft, setDraft] = useState<SettingsDraft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [memoryDraft, setMemoryDraft] = useState<MemoryDraft | null>(null)
  const [memoryDirty, setMemoryDirty] = useState(false)
  const [memorySaveError, setMemorySaveError] = useState<string | null>(null)
  const [memoryNotice, setMemoryNotice] = useState<string | null>(null)
  const [preview, setPreview] = useState<ModePreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [stateError, setStateError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [writing, setWriting] = useState(false)
  const active = useRef(false)
  const writeLock = useRef(false)
  const dirtyRef = useRef(false)
  const draftRevision = useRef(0)
  const memoryDirtyRef = useRef(false)
  const memoryDraftRevision = useRef(0)
  const stateSequence = useRef(0)
  const controllers = useRef(new Set<AbortController>())
  const stateController = useRef<AbortController | null>(null)
  const busy = loading || writing

  const newController = useCallback(() => {
    const controller = new AbortController()
    controllers.current.add(controller)
    return controller
  }, [])

  const acceptState = useCallback((next: ModeState, replaceDraft = false, replaceMemoryDraft = false) => {
    setState(next)
    if (replaceDraft || !dirtyRef.current) {
      setDraft(settingsDraft(next))
      dirtyRef.current = false
      setDirty(false)
    }
    if (next.memory !== undefined && (replaceMemoryDraft || !memoryDirtyRef.current)) {
      setMemoryDraft(memorySettingsDraft(next.memory))
      memoryDirtyRef.current = false
      setMemoryDirty(false)
    }
  }, [])

  const load = useCallback(async () => {
    if (!active.current || writeLock.current) return
    stateController.current?.abort()
    const controller = newController()
    stateController.current = controller
    const sequence = ++stateSequence.current
    setLoading(true)
    try {
      const next = await call('state', { signal: controller.signal })
      if (!active.current || controller.signal.aborted || sequence !== stateSequence.current) return
      acceptState(next)
      setStateError(null)
    } catch (cause) {
      if (active.current && !controller.signal.aborted && sequence === stateSequence.current) {
        setStateError(message(cause))
      }
    } finally {
      controllers.current.delete(controller)
      if (active.current && sequence === stateSequence.current) setLoading(false)
    }
  }, [acceptState, newController])

  useEffect(() => {
    active.current = true
    void load()
    const refresh = () => { void load() }
    window.addEventListener('focus', refresh)
    return () => {
      active.current = false
      ++stateSequence.current
      for (const controller of controllers.current) controller.abort()
      controllers.current.clear()
      window.removeEventListener('focus', refresh)
    }
  }, [load])

  const loaded = state !== null
  useEffect(() => {
    if (!loaded) return
    const controller = newController()
    void request<{ preview?: ModePreview }>('preview', { signal: controller.signal })
      .then((record) => {
        if (!active.current || controller.signal.aborted) return
        if (record.preview === undefined) throw new Error('未收到压缩示例，请重试')
        setPreview(record.preview)
        setPreviewError(null)
      })
      .catch((cause: unknown) => {
        if (active.current && !controller.signal.aborted) setPreviewError(message(cause))
      })
      .finally(() => { controllers.current.delete(controller) })
    return () => { controller.abort() }
  }, [loaded, newController])

  const editMemory = (update: (previous: MemoryDraft) => MemoryDraft) => {
    memoryDirtyRef.current = true
    ++memoryDraftRevision.current
    setMemoryDirty(true)
    setMemoryNotice(null)
    setMemoryDraft(previous => previous === null ? null : update(previous))
  }

  const editDraft = (key: keyof SettingsDraft, value: string) => {
    dirtyRef.current = true
    ++draftRevision.current
    setDirty(true)
    setNotice(null)
    setDraft((previous) => previous === null ? null : { ...previous, [key]: value })
  }

  const write = useCallback(async (leaf: string, body: unknown) => {
    if (!active.current || writeLock.current) return
    writeLock.current = true
    stateController.current?.abort()
    ++stateSequence.current
    setLoading(false)
    setWriting(true)
    if (leaf === 'memory') { setMemorySaveError(null); setMemoryNotice(null) }
    else { setSaveError(null); setNotice(null) }
    const revision = draftRevision.current
    const memoryRevision = memoryDraftRevision.current
    const controller = newController()
    try {
      const next = await post(leaf, body, controller.signal)
      if (!active.current || controller.signal.aborted) return
      acceptState(next, leaf === 'settings' && revision === draftRevision.current,
        leaf === 'memory' && memoryRevision === memoryDraftRevision.current)
      setStateError(null)
      if (leaf === 'settings') {
        setNotice(next.settingsInherited ? '已恢复预设。' : '已保存，下次压缩生效。')
      } else if (leaf === 'memory') {
        setMemoryNotice(next.memoryInherited ? '已恢复预设。' : '记忆设置已保存。')
      }
    } catch (cause) {
      if (active.current && !controller.signal.aborted) {
        if (leaf === 'memory') setMemorySaveError(message(cause))
        else setSaveError(message(cause))
      }
    } finally {
      controllers.current.delete(controller)
      writeLock.current = false
      if (active.current) setWriting(false)
    }
  }, [acceptState, newController])

  const save = (event: { preventDefault(): void }) => {
    event.preventDefault()
    if (draft === null || writeLock.current) return
    try { void write('settings', draftSettings(draft)) }
    catch (cause) { setSaveError(message(cause)) }
  }

  const saveMemory = (event: { preventDefault(): void }) => {
    event.preventDefault()
    if (memoryDraft === null || writeLock.current) return
    try { void write('memory', draftMemorySettings(memoryDraft)) }
    catch (cause) { setMemorySaveError(message(cause)) }
  }

  return {
    state, stateError, busy, writing, preview, previewError, load, write,
    draft, dirty, editDraft, save, saveError, notice,
    memoryDraft, memoryDirty, editMemory, saveMemory, memorySaveError, memoryNotice,
  }
}
