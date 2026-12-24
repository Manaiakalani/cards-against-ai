import type { SupabaseClient, User } from '@supabase/supabase-js'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey)

let client: SupabaseClient | null = null
let loading: Promise<SupabaseClient | null> | null = null
let authenticating: Promise<User | null> | null = null

/** Sync handle after `loadSupabase()` has resolved. Null until then. */
export function getSupabase(): SupabaseClient | null {
  return client
}

/** Dynamically import supabase-js so the splash/solo path does not pay for it. */
export function loadSupabase(): Promise<SupabaseClient | null> {
  if (!isSupabaseConfigured) return Promise.resolve(null)
  if (client) return Promise.resolve(client)
  if (typeof window === 'undefined') return Promise.resolve(null)
  if (!loading) {
    loading = import('@supabase/supabase-js').then(({ createClient }) => {
      client = createClient(supabaseUrl, supabaseAnonKey, {
        realtime: {
          params: {
            eventsPerSecond: 10,
          },
        },
      })
      return client
    })
  }
  return loading
}

/**
 * Return the persisted user, or create an anonymous user for owner-scoped push data
 * and authenticated Edge Function calls. Anonymous sign-in must be enabled in Supabase.
 */
export async function ensureSupabaseUser(): Promise<User | null> {
  const supabase = await loadSupabase()
  if (!supabase) return null

  const { data } = await supabase.auth.getSession()
  if (data.session?.user) return data.session.user

  if (!authenticating) {
    authenticating = supabase.auth
      .signInAnonymously()
      .then(({ data: authData, error }) => (error ? null : authData.user))
      .catch(() => null)
      .finally(() => {
        authenticating = null
      })
  }
  return authenticating
}

export function preloadSupabase() {
  if (isSupabaseConfigured) void loadSupabase()
}
