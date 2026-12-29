/**
 * The tabs of one browser share the sign-in. They tell each other who is signed in now, so no tab
 * goes on showing the person who was signed in before.
 */
interface Message {
  /** null: signed out. */
  userId: number | null
}

const NAME = 'csc-sign-in'

function open(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(NAME)
  } catch {
    return null // blocked: every tab notices at its next request
  }
}

/** Tells the other tabs. */
export function tellOtherTabs(userId: number | null): void {
  const channel = open()
  channel?.postMessage({ userId } satisfies Message)
  channel?.close()
}

/** Calls `heard` when another tab signs in or out; returns how to stop. */
export function listenToOtherTabs(heard: (userId: number | null) => void): () => void {
  const channel = open()
  if (!channel) return () => {}
  channel.onmessage = (e: MessageEvent<Partial<Message> | null>) => {
    const id = e.data?.userId
    if (id === null || typeof id === 'number') heard(id)
  }
  return () => channel.close()
}
