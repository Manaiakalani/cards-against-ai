// Push subscription ownership policies live in supabase/migrations.
// The service-role key is used only in this server-side function; browsers use anonymous auth.

import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const DEFAULT_ALLOWED_ORIGINS = [
  'https://cards.tinyinternet.company',
  'https://manaiakalani.github.io',
]
const ALLOWED_ORIGINS = new Set(
  (Deno.env.get('ALLOWED_ORIGINS') ?? DEFAULT_ALLOWED_ORIGINS.join(','))
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
)

const COOLDOWN_MS = 8000
const USER_WINDOW_MS = 60_000
const USER_MAX_REQUESTS = 30
const MAX_BODY_BYTES = 4096
const lastSentByRoom = new Map<string, number>()
const lastSentByUserRoom = new Map<string, number>()
const userRequestTimes = new Map<string, number[]>()

type GameLike = {
  phase?: string
  czarId?: string
  submissions?: { playerId: string }[]
  players?: { id: string; isBot?: boolean; isCardCzar?: boolean }[]
  roomCode?: string
}

type SubRow = { player_id: string; endpoint: string; p256dh: string; auth: string }
type NotifyPayload = { roomCode: string; exceptPlayerId: string }

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin')
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

function originAllowed(req: Request): boolean {
  const origin = req.headers.get('Origin')
  return !origin || ALLOWED_ORIGINS.has(origin)
}

function json(
  body: Record<string, unknown>,
  status: number,
  cors: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(body, { status, headers: { ...cors, ...extraHeaders } })
}

async function parsePayload(req: Request): Promise<NotifyPayload | null> {
  const contentLength = Number(req.headers.get('Content-Length') ?? 0)
  if (contentLength > MAX_BODY_BYTES) return null

  try {
    const body: unknown = await req.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null
    const { roomCode, exceptPlayerId } = body as Record<string, unknown>
    if (typeof roomCode !== 'string' || typeof exceptPlayerId !== 'string') return null

    const normalizedRoom = roomCode.toUpperCase()
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(normalizedRoom)) return null
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(exceptPlayerId)) return null
    return { roomCode: normalizedRoom, exceptPlayerId }
  } catch {
    return null
  }
}

function isPlayersTurn(state: GameLike, playerId: string): boolean {
  const player = state.players?.find((p) => p.id === playerId)
  if (!player) return false
  if (state.phase === 'playing') {
    return !player.isCardCzar && !(state.submissions ?? []).some((s) => s.playerId === playerId)
  }
  if (state.phase === 'judging') return player.id === state.czarId
  return false
}

function consumeUserBudget(userId: string, now: number): boolean {
  const recent = (userRequestTimes.get(userId) ?? []).filter((time) => now - time < USER_WINDOW_MS)
  if (recent.length >= USER_MAX_REQUESTS) {
    userRequestTimes.set(userId, recent)
    return false
  }
  recent.push(now)
  userRequestTimes.set(userId, recent)
  return true
}

function pruneRateLimits(now: number) {
  if (lastSentByUserRoom.size < 1000 && userRequestTimes.size < 1000) return
  for (const [key, time] of lastSentByUserRoom) {
    if (now - time >= USER_WINDOW_MS) lastSentByUserRoom.delete(key)
  }
  for (const [key, time] of lastSentByRoom) {
    if (now - time >= USER_WINDOW_MS) lastSentByRoom.delete(key)
  }
  for (const [userId, times] of userRequestTimes) {
    const recent = times.filter((time) => now - time < USER_WINDOW_MS)
    if (recent.length) userRequestTimes.set(userId, recent)
    else userRequestTimes.delete(userId)
  }
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req)
  if (!originAllowed(req)) return json({ ok: false, error: 'origin not allowed' }, 403, cors)
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') {
    return json({ ok: false, error: 'method not allowed' }, 405, cors, { Allow: 'POST, OPTIONS' })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ ok: false, error: 'function is not configured' }, 500, cors)
  }

  const authorization = req.headers.get('Authorization') ?? ''
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
  if (!token) return json({ ok: false, error: 'authentication required' }, 401, cors)

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: authData, error: authError } = await supabase.auth.getUser(token)
  if (authError || !authData.user) {
    return json({ ok: false, error: 'invalid or expired session' }, 401, cors)
  }
  const userId = authData.user.id

  const payload = await parsePayload(req)
  if (!payload) return json({ ok: false, error: 'invalid payload' }, 400, cors)
  const { roomCode, exceptPlayerId } = payload

  const now = Date.now()
  pruneRateLimits(now)
  if (!consumeUserBudget(userId, now)) {
    return json({ ok: false, error: 'rate limit exceeded' }, 429, cors, { 'Retry-After': '60' })
  }

  const { data, error } = await supabase.rpc('get_async_game', { p_code: roomCode })
  if (error || !data?.state) {
    return json({ ok: false, error: 'room not found' }, 404, cors)
  }

  const state = data.state as GameLike
  const participant = state.players?.find((player) => player.id === exceptPlayerId && !player.isBot)
  if (!participant || (state.roomCode && state.roomCode.toUpperCase() !== roomCode)) {
    return json({ ok: false, error: 'caller is not a room participant' }, 403, cors)
  }

  const userRoomKey = `${userId}:${roomCode}`
  const previousUserRoomSend = lastSentByUserRoom.get(userRoomKey) ?? 0
  const previousRoomSend = lastSentByRoom.get(roomCode) ?? 0
  if (now - previousUserRoomSend < COOLDOWN_MS || now - previousRoomSend < COOLDOWN_MS) {
    return json({ ok: true, skipped: 'cooldown' }, 200, cors)
  }
  lastSentByUserRoom.set(userRoomKey, now)
  lastSentByRoom.set(roomCode, now)

  const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY')
  const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY')
  const vapidSubject = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:hello@tinyinternet.company'
  if (!vapidPublic || !vapidPrivate) {
    return json({ ok: false, error: 'push is not configured' }, 501, cors)
  }

  const { data: rows, error: subscriptionsError } = await supabase
    .from('push_subscriptions')
    .select('player_id, endpoint, p256dh, auth')
    .eq('room_code', roomCode)
  if (subscriptionsError) {
    return json({ ok: false, error: 'could not load subscriptions' }, 502, cors)
  }

  const fromTable: SubRow[] = rows ?? []
  const seen = new Set<string>()
  const due: SubRow[] = []
  for (const sub of fromTable) {
    if (seen.has(sub.endpoint)) continue
    seen.add(sub.endpoint)
    if (!sub.player_id || sub.player_id === exceptPlayerId) continue
    if (!isPlayersTurn(state, sub.player_id)) continue
    due.push(sub)
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate)
  const url = `https://cards.tinyinternet.company/?room=${encodeURIComponent(roomCode)}`
  const notificationPayload = JSON.stringify({
    title: 'Your turn',
    body: 'Cards Against AI — play a card or judge.',
    url,
  })

  const dead: string[] = []
  await Promise.all(
    due.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          notificationPayload,
        )
      } catch (err) {
        const status = Number((err as { statusCode?: number }).statusCode ?? 0)
        if (status === 404 || status === 410) dead.push(sub.endpoint)
      }
    }),
  )

  if (dead.length) {
    await supabase.from('push_subscriptions').delete().in('endpoint', dead)
  }

  return json({ ok: true, sent: due.length - dead.length, pruned: dead.length }, 200, cors)
})
