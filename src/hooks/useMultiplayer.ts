'use client'

import { useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react'
import { ensureSupabaseUser, getSupabase, loadSupabase } from '@/lib/supabase'
import {
  parsePresencePlayer,
  parseBroadcastGameState,
  parseGameAction,
} from '@/lib/wireProtocol'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type {
  GameState,
  GameAction,
  BroadcastGameState,
  MultiplayerState,
  PresencePlayer,
} from '@/types/game'

// `useLayoutEffect` warns during Next.js's static-export prerender (no DOM).
// In the browser it's needed here: it flushes synchronously right after
// commit, before the event loop yields to any external async event (e.g. a
// Realtime broadcast), so `optionsRef` can never be read stale by a channel
// handler. A plain `useEffect` doesn't give that guarantee.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function generatePlayerId(): string {
  return `player-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  return Array.from({ length: 6 }, () =>
    chars[Math.floor(Math.random() * chars.length)]
  ).join('')
}

/** Sanitize full game state for a specific player — hide other hands */
export function sanitizeStateForPlayer(
  state: GameState,
  playerId: string
): BroadcastGameState {
  const player = state.players.find((p) => p.id === playerId)
  // Redact submissions and selectedCard until judging/results/ended —
  // otherwise a modified client can see everyone's cards before the reveal.
  const revealPhases: GameState['phase'][] = ['revealing', 'judging', 'results', 'scoreboard', 'ended']
  const shouldReveal = revealPhases.includes(state.phase)
  return {
    phase: state.phase,
    currentRound: state.currentRound,
    currentBlackCard: state.currentBlackCard,
    players: state.players.map(({ hand, selectedCard, ...rest }) => ({
      ...rest,
      selectedCard: shouldReveal ? selectedCard : null,
    })),
    submissions: shouldReveal ? state.submissions : [],
    roundWinner: state.roundWinner,
    roundHistory: state.roundHistory,
    settings: state.settings,
    roomCode: state.roomCode,
    czarId: state.czarId,
    playMode: state.playMode,
    roundRedraws: state.roundRedraws ?? [],
    roundReboots: state.roundReboots ?? [],
    yourHand: player?.hand ?? [],
    yourId: playerId,
  }
}

/** Reconstruct full GameState on client from broadcast + local hand */
export function hydrateClientState(broadcast: BroadcastGameState): GameState {
  return {
    phase: broadcast.phase,
    currentRound: broadcast.currentRound,
    currentBlackCard: broadcast.currentBlackCard,
    players: broadcast.players.map((p) => ({
      ...p,
      hand: p.id === broadcast.yourId ? broadcast.yourHand : [],
      selectedCard: null,
    })),
    submissions: broadcast.submissions,
    roundWinner: broadcast.roundWinner,
    roundHistory: broadcast.roundHistory,
    settings: broadcast.settings,
    roomCode: broadcast.roomCode,
    czarId: broadcast.czarId,
    playMode: broadcast.playMode,
    blackCardPool: [],
    whiteCardPool: [],
    roundRedraws: broadcast.roundRedraws ?? [],
    roundReboots: broadcast.roundReboots ?? [],
  }
}

interface UseMultiplayerOptions {
  onStateUpdate?: (state: BroadcastGameState) => void
  onAction?: (action: GameAction) => void
  onPlayerJoin?: (player: PresencePlayer) => void
  onPlayerLeave?: (player: PresencePlayer) => void
  onError?: (error: string) => void
}

export function useMultiplayer(options: UseMultiplayerOptions = {}) {
  const [mpState, setMpState] = useState<MultiplayerState>({
    role: 'local',
    connected: false,
    roomCode: '',
    playerId: '',
    error: null,
  })
  const [presencePlayers, setPresencePlayers] = useState<PresencePlayer[]>([])

  const channelRef = useRef<RealtimeChannel | null>(null)
  const setupIdRef = useRef(0)
  const optionsRef = useRef(options)
  // Keep the ref in sync after every render (not during it) so callbacks
  // always see the latest options without making `setupChannel` unstable.
  // Layout effect (not passive) so this can't lose a race with an
  // in-flight Realtime event — see useIsomorphicLayoutEffect above.
  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options
  })

  /** Clean up channel on unmount */
  useEffect(() => {
    return () => {
      setupIdRef.current += 1
      const sb = getSupabase()
      if (channelRef.current && sb) {
        sb.removeChannel(channelRef.current)
        channelRef.current = null
      }
    }
  }, [])

  const setupChannel = useCallback(
    (
      roomCode: string,
      playerId: string,
      playerInfo: { name: string; avatar: string; avatarBg: string },
      isHost: boolean
    ) => {
      const setupId = ++setupIdRef.current
      const existing = getSupabase()
      if (channelRef.current && existing) {
        existing.removeChannel(channelRef.current)
        channelRef.current = null
      }

      void loadSupabase().then((sb) => {
        if (!sb || setupId !== setupIdRef.current) return

      const channel = sb.channel(`room:${roomCode}`, {
        config: { broadcast: { self: false }, presence: { key: playerId } },
      })

      // Presence: track joins/leaves
      channel.on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState<PresencePlayer>()
        const players: PresencePlayer[] = []
        for (const key of Object.keys(state)) {
          const presences = state[key]
          if (presences?.[0]) players.push(presences[0])
        }
        setPresencePlayers(players)
      })

      channel.on(
        'presence',
        { event: 'join' },
        ({ newPresences }) => {
          const joined = parsePresencePlayer(newPresences[0])
          if (joined) optionsRef.current.onPlayerJoin?.(joined)
        }
      )

      channel.on(
        'presence',
        { event: 'leave' },
        ({ leftPresences }) => {
          const left = parsePresencePlayer(leftPresences[0])
          if (left) optionsRef.current.onPlayerLeave?.(left)
        }
      )

      // Game state broadcasts (host → clients). Every client on the shared
      // channel receives every personalized broadcast, so we must drop any
      // payload that isn't addressed to this client — otherwise another
      // player's hand briefly ends up in our local state (privacy leak +
      // visible flicker).
      channel.on('broadcast', { event: 'game:state' }, ({ payload }) => {
        const state = parseBroadcastGameState(payload)
        if (!state || state.yourId !== playerId) return
        optionsRef.current.onStateUpdate?.(state)
      })

      // Action broadcasts (clients → host)
      channel.on('broadcast', { event: 'game:action' }, ({ payload }) => {
        const action = parseGameAction(payload)
        if (action) optionsRef.current.onAction?.(action)
      })

      channel
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            await channel.track({
              id: playerId,
              name: playerInfo.name,
              avatar: playerInfo.avatar,
              avatarBg: playerInfo.avatarBg,
              isHost,
              onlineAt: new Date().toISOString(),
            } satisfies PresencePlayer)

            setMpState((prev) => ({ ...prev, connected: true, error: null }))
          } else if (status === 'CHANNEL_ERROR') {
            setMpState((prev) => ({
              ...prev,
              connected: false,
              error: 'Connection error - check your internet',
            }))
            optionsRef.current.onError?.('Connection error')
          } else if (status === 'TIMED_OUT') {
            setMpState((prev) => ({
              ...prev,
              connected: false,
              error: 'Connection timed out',
            }))
            optionsRef.current.onError?.('Connection timed out')
          }
        })

      channelRef.current = channel
      })
    },
    []
  )

  /** Host creates a new room */
  const createRoom = useCallback(
    async (playerInfo: { name: string; avatar: string; avatarBg: string }) => {
      const roomCode = generateRoomCode()
      // Bind the player identity to the Supabase auth user (anonymous auth is
      // enough) so another browser cannot claim the host's ID. Fall back to
      // the local ID only when Supabase auth is unavailable (offline/dev).
      const user = await ensureSupabaseUser()
      const playerId = user?.id ?? 'player-1'

      setMpState({
        role: 'host',
        connected: false,
        roomCode,
        playerId,
        error: null,
      })

      setupChannel(roomCode, playerId, playerInfo, true)
      return { roomCode, playerId }
    },
    [setupChannel]
  )

  /** Client joins an existing room */
  const joinRoom = useCallback(
    async (
      roomCode: string,
      playerInfo: { name: string; avatar: string; avatarBg: string }
    ) => {
      const user = await ensureSupabaseUser()
      const playerId = user?.id ?? generatePlayerId()

      setMpState({
        role: 'client',
        connected: false,
        roomCode: roomCode.toUpperCase(),
        playerId,
        error: null,
      })

      setupChannel(roomCode.toUpperCase(), playerId, playerInfo, false)
      return { playerId }
    },
    [setupChannel]
  )

  /** Host broadcasts game state to all clients */
  const broadcastState = useCallback(
    (state: GameState) => {
      if (!channelRef.current || mpState.role !== 'host') return

      // Send personalized state to each non-host, non-bot player
      const remotePlayers = state.players.filter(
        (p) => !p.isBot && !p.isHost
      )

      for (const player of remotePlayers) {
        const sanitized = sanitizeStateForPlayer(state, player.id)
        channelRef.current.send({
          type: 'broadcast',
          event: 'game:state',
          payload: sanitized,
        })
      }

      // Also broadcast a "spectator" version for late joiners
      // (uses empty hand since they'll get personalized state on join)
    },
    [mpState.role]
  )

  /** Client sends an action to the host */
  const sendAction = useCallback(
    (action: GameAction) => {
      if (!channelRef.current) return
      channelRef.current.send({
        type: 'broadcast',
        event: 'game:action',
        payload: action,
      })
    },
    []
  )

  /** Disconnect and clean up */
  const disconnect = useCallback(() => {
    setupIdRef.current += 1
    const sb = getSupabase()
    if (channelRef.current && sb) {
      sb.removeChannel(channelRef.current)
      channelRef.current = null
    }
    setMpState({
      role: 'local',
      connected: false,
      roomCode: '',
      playerId: '',
      error: null,
    })
    setPresencePlayers([])
  }, [])

  return {
    mpState,
    presencePlayers,
    createRoom,
    joinRoom,
    broadcastState,
    sendAction,
    disconnect,
    isMultiplayer: mpState.role !== 'local',
    isHost: mpState.role === 'host',
    isClient: mpState.role === 'client',
  }
}
