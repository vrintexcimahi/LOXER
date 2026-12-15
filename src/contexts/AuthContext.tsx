import { useEffect, useState, useCallback, ReactNode } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { isLocalMode, isSupabaseConfigured, supabase } from '../lib/supabase';
import { UserMeta, UserRole } from '../lib/types';
import { DEFAULT_ADMIN_EMAIL, isDefaultAdminEmail } from '../lib/constants';
import { AuthContext } from './auth-context';

const OAUTH_SIGNUP_STORAGE_KEY = 'loxer-oauth-signup-intent';

interface OAuthSignupIntent {
  role: UserRole;
  fullName: string;
  phone: string;
  email?: string;
  avatarUrl?: string;
  mode: 'login' | 'register';
  createdAt: number;
}

function readOAuthSignupIntent() {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(OAUTH_SIGNUP_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<OAuthSignupIntent>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.createdAt !== 'number') return null;

    const maxAgeMs = 30 * 60 * 1000;
    if (Date.now() - parsed.createdAt > maxAgeMs) {
      window.localStorage.removeItem(OAUTH_SIGNUP_STORAGE_KEY);
      return null;
    }

    return {
      role: parsed.role === 'employer' ? 'employer' : 'seeker',
      fullName: String(parsed.fullName || ''),
      phone: String(parsed.phone || ''),
      email: typeof parsed.email === 'string' ? parsed.email : '',
      avatarUrl: typeof parsed.avatarUrl === 'string' ? parsed.avatarUrl : '',
      mode: parsed.mode === 'register' ? 'register' : 'login',
      createdAt: parsed.createdAt,
    } satisfies OAuthSignupIntent;
  } catch {
    return null;
  }
}

function writeOAuthSignupIntent(intent: OAuthSignupIntent) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(OAUTH_SIGNUP_STORAGE_KEY, JSON.stringify(intent));
}

function clearOAuthSignupIntent() {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(OAUTH_SIGNUP_STORAGE_KEY);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [userMeta, setUserMeta] = useState<UserMeta | null>(null);
  const [loading, setLoading] = useState(true);

  async function ensureOAuthProvisioning(authUser: User, currentMeta: UserMeta | null) {
    if (!supabase) return currentMeta;

    const pendingIntent = readOAuthSignupIntent();
    if (!pendingIntent && currentMeta) return currentMeta;

    let nextMeta = currentMeta;
    const desiredRole = pendingIntent?.role || currentMeta?.role || 'seeker';
    const derivedFullName =
      pendingIntent?.fullName.trim() ||
      String(authUser.user_metadata?.full_name || authUser.user_metadata?.name || authUser.email?.split('@')[0] || 'Pengguna LOXER');
    const derivedPhone = pendingIntent?.phone.trim() || String(authUser.user_metadata?.phone || '');

    if (!nextMeta || nextMeta.role !== desiredRole) {
      const { data: upsertedMeta, error: metaError } = await supabase
        .from('users_meta')
        .upsert(
          {
            id: authUser.id,
            email: authUser.email || '',
            role: desiredRole,
          },
          { onConflict: 'id' }
        )
        .select('*')
        .maybeSingle();

      if (metaError) {
        console.warn('[AuthContext] Gagal upsert users_meta untuk OAuth:', metaError.message);
      } else if (upsertedMeta) {
        nextMeta = upsertedMeta as UserMeta;
      }
    }

    if (desiredRole === 'seeker') {
      const { data: existingProfile, error: profileError } = await supabase
        .from('seeker_profiles')
        .select('id, full_name, phone')
        .eq('user_id', authUser.id)
        .maybeSingle();

      if (profileError) {
        console.warn('[AuthContext] Gagal memeriksa seeker_profiles OAuth:', profileError.message);
      } else if (!existingProfile) {
        const { error: insertProfileError } = await supabase.from('seeker_profiles').insert({
          user_id: authUser.id,
          full_name: derivedFullName,
          phone: derivedPhone,
        });

        if (insertProfileError) {
          console.warn('[AuthContext] Gagal membuat seeker_profiles untuk OAuth:', insertProfileError.message);
        }
      }
    } else if (desiredRole === 'employer') {
      const { data: existingComp, error: compError } = await supabase
        .from('companies')
        .select('id, name')
        .eq('user_id', authUser.id)
        .maybeSingle();

      if (compError) {
        console.warn('[AuthContext] Gagal memeriksa companies OAuth:', compError.message);
      } else if (!existingComp) {
        const { error: insertCompError } = await supabase.from('companies').insert({
          user_id: authUser.id,
          name: derivedFullName,
        });

        if (insertCompError) {
          console.warn('[AuthContext] Gagal membuat companies untuk OAuth:', insertCompError.message);
        }
      }
    }

    if (nextMeta) clearOAuthSignupIntent();
    return nextMeta;
  }

  const fetchUserMeta = useCallback(async (authUser: User) => {
    if (!supabase) return;
    const { data, error } = await supabase
      .from('users_meta')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    if (error) {
      console.error('[AuthContext] Gagal memuat users_meta:', error);
      setUserMeta(null);
      return;
    }

    const isDefaultAdmin = isDefaultAdminEmail(authUser.email);
    let nextMeta = data as UserMeta | null;

    if (isDefaultAdmin && !nextMeta?.is_banned && (!nextMeta || (nextMeta.role !== 'admin' && nextMeta.role !== 'superadmin'))) {
      const payload = {
        id: authUser.id,
        email: authUser.email || DEFAULT_ADMIN_EMAIL,
        role: 'admin' as const,
      };

      const { data: repairedMeta, error: repairError } = nextMeta
        ? await supabase.from('users_meta').update(payload).eq('id', authUser.id).select('*').maybeSingle()
        : await supabase.from('users_meta').insert(payload).select('*').maybeSingle();

      if (repairError) {
        // Try server-side repair through local admin proxy (uses service role key when available).
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData.session?.access_token;
          if (token) {
            const res = await fetch('/api/admin/ensure-default-admin', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
              },
            });
            if (res.ok) {
              const payload = (await res.json()) as { meta?: UserMeta };
              if (payload.meta) {
                nextMeta = payload.meta;
              }
            }
          }
        } catch (proxyError) {
          console.warn('[AuthContext] Proxy ensure default admin gagal:', proxyError);
        }

        if (!nextMeta || nextMeta.role !== 'admin') {
          // Final fallback for routing guard: keep default admin account on admin workspace.
          // DB can still be repaired later by service-role endpoint.
          nextMeta = {
            id: authUser.id,
            email: authUser.email || DEFAULT_ADMIN_EMAIL,
            role: 'admin',
            created_at: nextMeta?.created_at || new Date().toISOString(),
            is_banned: Boolean(nextMeta?.is_banned),
          };
        }

        console.warn('[AuthContext] Auto repair default admin gagal, fallback ke role admin lokal:', repairError.message);
      } else if (repairedMeta) {
        nextMeta = repairedMeta as UserMeta;
      }
    }

    if (!isDefaultAdmin) {
      nextMeta = await ensureOAuthProvisioning(authUser, nextMeta);
    }

    if (nextMeta && nextMeta.role === 'employer' && !nextMeta.company_id) {
      try {
        const { data: comp } = await supabase
          .from('companies')
          .select('id')
          .eq('user_id', authUser.id)
          .maybeSingle();
        if (comp) {
          nextMeta = { ...nextMeta, company_id: comp.id };
        }
      } catch {
        // ignore
      }
    }

    setUserMeta(nextMeta);
  }, []);

  async function refreshMeta() {
    if (user) await fetchUserMeta(user);
  }

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    // Safety timeout: jamin loader tidak pernah menggantung lebih dari 2.5 detik
    const safetyTimer = setTimeout(() => {
      setLoading(false);
    }, 2500);

    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const simRole = typeof window !== 'undefined' ? (searchParams?.get('sim_role') || (window.name?.startsWith('loxer_sim_') ? window.name.replace('loxer_sim_', '') : null)) : null;
    const rawPreviewRole = searchParams?.get('preview_role') || simRole;
    const previewRole = rawPreviewRole && ['admin', 'employer', 'seeker', 'freelancer', 'jasa'].includes(rawPreviewRole) ? rawPreviewRole : null;

    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (session?.user) {
          setSession(session);
          setUser(session.user);
          fetchUserMeta(session.user).finally(() => {
            clearTimeout(safetyTimer);
            setLoading(false);
          });
          return;
        }

        if (previewRole) {
          const mockUser: User = {
            id: `preview-${previewRole}-id`,
            email: previewRole === 'admin' ? DEFAULT_ADMIN_EMAIL : `${previewRole}@loxer.id`,
            app_metadata: {},
            user_metadata: {
              full_name:
                previewRole === 'admin'
                  ? 'Super Admin (Preview)'
                  : previewRole === 'employer'
                  ? 'HRD PT Maju (Preview)'
                  : previewRole === 'freelancer' || previewRole === 'jasa'
                  ? 'Penyedia Jasa Mandiri (Preview)'
                  : 'Budi Santoso (Preview)',
            },
            aud: 'authenticated',
            created_at: new Date().toISOString(),
          } as unknown as User;

          const mockMeta: UserMeta = {
            id: `preview-${previewRole}-id`,
            email: mockUser.email || '',
            role: previewRole === 'admin' ? 'admin' : previewRole === 'employer' ? 'employer' : 'seeker',
            created_at: new Date().toISOString(),
            is_banned: false,
          };

          if (previewRole === 'admin') {
            try {
              sessionStorage.setItem('loxer_admin_unlocked', 'true');
            } catch {
              // ignore storage error
            }
          }

          setSession({ user: mockUser, access_token: 'preview-token' } as unknown as Session);
          setUser(mockUser);
          setUserMeta(mockMeta);
          clearTimeout(safetyTimer);
          setLoading(false);
          return;
        }

        setSession(null);
        setUser(null);
        setUserMeta(null);
        clearTimeout(safetyTimer);
        setLoading(false);
      })
      .catch(() => {
        clearTimeout(safetyTimer);
        setLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setUser(session?.user ?? null);
      if (session?.user) {
        (async () => {
          await fetchUserMeta(session.user);
        })();
      } else {
        setUserMeta(null);
      }
    });

    const handleSimChange = async () => {
      setUserMeta(null);
      try {
        const { data } = await supabase.auth.getSession();
        setSession(data.session);
        setUser(data.session?.user ?? null);
        if (data.session?.user) {
          await fetchUserMeta(data.session.user);
        }
      } catch {
        // ignore
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('loxer:sim-session-switched', handleSimChange);
      window.addEventListener('loxer:sim-session-cleared', handleSimChange);
    }

    return () => {
      clearTimeout(safetyTimer);
      subscription.unsubscribe();
      if (typeof window !== 'undefined') {
        window.removeEventListener('loxer:sim-session-switched', handleSimChange);
        window.removeEventListener('loxer:sim-session-cleared', handleSimChange);
      }
    };
  }, [fetchUserMeta]);

  useEffect(() => {
    if (!supabase || !user?.id) return;

    const channel = supabase
      .channel(`auth-meta-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'users_meta', filter: `id=eq.${user.id}` }, (payload) => {
        if (payload.eventType === 'DELETE') {
          setUserMeta(null);
          return;
        }

        const next = payload.new as UserMeta | null;
        if (next) {
          setUserMeta(next);
          return;
        }

        // Fallback safety in case payload doesn't include row data.
        if (user) fetchUserMeta(user);
      })
      .subscribe();

    return () => {
      channel.unsubscribe();
    };
  }, [user, fetchUserMeta]);

  // Proactive Silent Background JWT Refresh & Visibility Keepalive
  useEffect(() => {
    if (!supabase || !session?.access_token) return;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const parseJwtExpMs = (token: string): number | null => {
      try {
        const parts = token.split('.');
        if (parts.length < 2) return null;
        const base64Url = parts[1];
        const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
        const jsonPayload = decodeURIComponent(
          (typeof window !== 'undefined' ? window.atob(base64) : Buffer.from(base64, 'base64').toString('binary'))
            .split('')
            .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
            .join('')
        );
        const payload = JSON.parse(jsonPayload);
        if (typeof payload.exp === 'number') {
          return payload.exp * 1000;
        }
      } catch {
        // ignore parsing error
      }
      return null;
    };

    const performSilentRefresh = async () => {
      try {
        if (!supabase) return;
        const { data, error } = await supabase.auth.refreshSession();
        if (!error && data?.session) {
          setSession(data.session);
          if (data.session.user) {
            setUser(data.session.user);
          }
        }
      } catch (err) {
        console.warn('[AuthContext] Silent token refresh notice:', err);
      }
    };

    const scheduleRefresh = () => {
      const expMs =
        (typeof session.expires_at === 'number' ? session.expires_at * 1000 : null) ||
        parseJwtExpMs(session.access_token);

      if (!expMs) return;

      const now = Date.now();
      const timeRemaining = expMs - now;
      // Refresh 5 minutes before expiry, or immediately if within 5 minutes
      const refreshBeforeMs = 5 * 60 * 1000;
      const delay = Math.max(timeRemaining - refreshBeforeMs, 10000);

      if (timeRemaining <= refreshBeforeMs) {
        performSilentRefresh();
      } else {
        refreshTimer = setTimeout(() => {
          performSilentRefresh();
        }, delay);
      }
    };

    scheduleRefresh();

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        const expMs =
          (typeof session.expires_at === 'number' ? session.expires_at * 1000 : null) ||
          parseJwtExpMs(session.access_token);
        if (expMs) {
          const timeRemaining = expMs - Date.now();
          if (timeRemaining < 5 * 60 * 1000) {
            performSilentRefresh();
          }
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibilityOrFocus);
    }

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleVisibilityOrFocus);
      }
    };
  }, [session?.access_token, session?.expires_at]);

  async function signUp(email: string, password: string, role: UserRole, fullName: string, phone: string) {
    if (!supabase) return { error: new Error('Supabase belum dikonfigurasi. Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.') };
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedFullName = fullName.trim();
    const normalizedPhone = phone.trim();
    const { data, error } = await supabase.auth.signUp({
      email: normalizedEmail,
      password,
      options: {
        data: {
          full_name: normalizedFullName,
          phone: normalizedPhone,
          role,
        },
      },
    });
    if (error) return { error };
    if (data.user) {
      await supabase.from('users_meta').upsert(
        {
          id: data.user.id,
          email: normalizedEmail,
          role,
        },
        { onConflict: 'id' }
      );

      if (role === 'seeker') {
        const { data: existingProf } = await supabase
          .from('seeker_profiles')
          .select('id')
          .eq('user_id', data.user.id)
          .maybeSingle();

        if (!existingProf) {
          await supabase.from('seeker_profiles').insert({
            user_id: data.user.id,
            full_name: normalizedFullName,
            phone: normalizedPhone,
          });
        }
      } else if (role === 'employer') {
        const { data: existingComp } = await supabase
          .from('companies')
          .select('id')
          .eq('user_id', data.user.id)
          .maybeSingle();

        if (!existingComp) {
          await supabase.from('companies').insert({
            user_id: data.user.id,
            name: normalizedFullName || normalizedEmail.split('@')[0],
          });
        }
      }
    }
    return { error: null };
  }

  async function signIn(email: string, password: string) {
    if (!supabase) return { error: new Error('Supabase belum dikonfigurasi. Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.') };
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error as Error | null };
  }

  async function signInWithGoogle(options?: { role?: UserRole; fullName?: string; phone?: string; email?: string; mode?: 'login' | 'register'; avatarUrl?: string; accessToken?: string; idToken?: string }) {
    if (!supabase) return { error: new Error('Supabase belum dikonfigurasi. Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.') };

    const intent: OAuthSignupIntent = {
      role: options?.role === 'employer' ? 'employer' : 'seeker',
      fullName: (options?.fullName || '').trim(),
      phone: (options?.phone || '').trim(),
      email: (options?.email || '').trim(),
      avatarUrl: (options?.avatarUrl || '').trim(),
      mode: options?.mode === 'register' ? 'register' : 'login',
      createdAt: Date.now(),
    };
    writeOAuthSignupIntent(intent);

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
        queryParams: {
          ...(options?.accessToken ? { access_token: options.accessToken } : {}),
          ...(options?.idToken ? { id_token: options.idToken } : {}),
          role: intent.role,
          fullName: intent.fullName,
          phone: intent.phone,
          avatarUrl: intent.avatarUrl || '',
          mode: intent.mode,
        },
      },
    });

    if (error) {
      clearOAuthSignupIntent();
      return { error: error as Error | null };
    }

    if (isLocalMode) {
      const sessionRes = await supabase.auth.getSession();
      if (sessionRes.data.session) {
        setSession(sessionRes.data.session);
        setUser(sessionRes.data.session.user);
        if (sessionRes.data.session.user) {
          const meta = await ensureOAuthProvisioning(sessionRes.data.session.user, null);
          setUserMeta(meta);
        }
      }
    }

    return { error: null };
  }

  async function requestOtp(params: { channel: 'email' | 'sms'; email?: string; phone?: string }) {
    if (!supabase) return { error: new Error('Supabase belum dikonfigurasi. Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.') };

    if (params.channel === 'sms') {
      const phone = (params.phone || '').trim();
      const { error } = await supabase.auth.signInWithOtp({
        phone,
        options: {
          shouldCreateUser: false,
          channel: 'sms',
        },
      });
      return { error: error as Error | null };
    }

    const email = (params.email || '').trim().toLowerCase();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
      },
    });
    return { error: error as Error | null };
  }

  async function verifyOtpCode(params: { channel: 'email' | 'sms'; email?: string; phone?: string; token: string }) {
    if (!supabase) return { error: new Error('Supabase belum dikonfigurasi. Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.') };

    const token = params.token.trim();
    if (params.channel === 'sms') {
      const phone = (params.phone || '').trim();
      const { error } = await supabase.auth.verifyOtp({
        phone,
        token,
        type: 'sms',
      });
      return { error: error as Error | null };
    }

    const email = (params.email || '').trim().toLowerCase();
    const { error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: 'email',
    });
    return { error: error as Error | null };
  }

  async function signOut() {
    if (!supabase) return;
    setSession(null);
    setUser(null);
    setUserMeta(null);
    await supabase.auth.signOut();
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        userMeta,
        loading,
        configured: isSupabaseConfigured,
        signUp,
        signIn,
        signInWithGoogle,
        requestOtp,
        verifyOtpCode,
        signOut,
        refreshMeta,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
