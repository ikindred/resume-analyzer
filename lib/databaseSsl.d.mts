export const SUPABASE_CA: string;

export function isSupabaseUrl(url: string): boolean;

export interface PoolConnection {
  connectionString: string;
  /** Only for Supabase hosts: verify against Supabase's root CA. */
  ssl?: { ca: string; rejectUnauthorized: boolean };
}

export function poolConnection(url: string): PoolConnection;
