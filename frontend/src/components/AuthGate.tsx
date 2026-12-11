'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import { useAuth } from '@/lib/auth/AuthProvider';
import { LOGIN_PATH, loginRedirectFor } from '@/lib/auth/redirect';

/**
 * Client-side route guard. UX only: the session lives in browser storage, so
 * the server cannot gate pages; the GraphQL API is the security boundary and
 * rejects every non-public field without a valid ID token.
 */
export default function AuthGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { state, configError } = useAuth();
  const isPublic = pathname === LOGIN_PATH;

  useEffect(() => {
    if (state.status === 'signedOut' && !isPublic && !configError) {
      router.replace(loginRedirectFor(pathname, window.location.search));
    }
  }, [state.status, isPublic, configError, pathname, router]);

  if (configError) {
    return (
      <Alert severity="error" role="alert">
        Sign-in is not configured: {configError}
      </Alert>
    );
  }
  if (isPublic || state.status === 'signedIn') return <>{children}</>;
  return (
    <Box
      sx={{ display: 'flex', justifyContent: 'center', py: 8 }}
      role="status"
      aria-label="Checking sign-in"
    >
      <CircularProgress />
    </Box>
  );
}
