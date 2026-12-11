'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import GoogleIcon from '@mui/icons-material/Google';
import PageHeader from '@/components/PageHeader';
import { useAuth } from '@/lib/auth/AuthProvider';
import { AuthError } from '@/lib/auth/identity-toolkit';
import { safeNextPath } from '@/lib/auth/redirect';

type Mode = 'signIn' | 'signUp';

function messageFor(error: unknown): string {
  return error instanceof AuthError ? error.message : 'Something went wrong. Please try again.';
}

function nextFromUrl(): string {
  return safeNextPath(new URLSearchParams(window.location.search).get('next'));
}

export default function LoginPage() {
  const router = useRouter();
  const { state, client, isEmulator, signIn, signUp, signInWithGoogle, completeGoogleSignIn } =
    useAuth();
  const [mode, setMode] = useState<Mode>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'form' | 'google' | 'redirect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);

  // Finish a Google redirect if we are on its return trip. Runs once per
  // mount (the ref survives Strict Mode's double effect); AuthClient also
  // consumes the pending state one-shot, so a reload cannot replay it.
  const completionStarted = useRef(false);
  useEffect(() => {
    if (!client || completionStarted.current) return;
    completionStarted.current = true;
    setBusy('redirect');
    completeGoogleSignIn()
      .then((next) => {
        if (next) setReturnTo(safeNextPath(next));
      })
      .catch((err: unknown) => setError(messageFor(err)))
      .finally(() => setBusy(null));
  }, [client, completeGoogleSignIn]);

  useEffect(() => {
    if (state.status === 'signedIn') {
      router.replace(returnTo ?? nextFromUrl());
    }
  }, [state.status, returnTo, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('form');
    setError(null);
    try {
      await (mode === 'signIn' ? signIn(email, password) : signUp(email, password));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleGoogle() {
    setBusy('google');
    setError(null);
    try {
      await signInWithGoogle(nextFromUrl());
    } catch (err) {
      setError(messageFor(err));
      setBusy(null);
    }
  }

  const disabled = busy !== null || state.status === 'signedIn';
  const isSignUp = mode === 'signUp';

  return (
    <Stack spacing={3} sx={{ maxWidth: 440, mx: 'auto' }}>
      <PageHeader
        title={isSignUp ? 'Create your account' : 'Sign in'}
        description="All your fantasy rosters, one dashboard."
      />
      <Card>
        <CardContent>
          <Stack spacing={2}>
            <Button
              variant="outlined"
              size="large"
              startIcon={
                busy === 'google' ? <CircularProgress size={16} color="inherit" /> : <GoogleIcon />
              }
              onClick={handleGoogle}
              disabled={disabled}
            >
              Continue with Google
            </Button>

            <Divider>or</Divider>

            <Stack component="form" spacing={2} onSubmit={handleSubmit} noValidate>
              <TextField
                label="Email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
                fullWidth
                disabled={disabled}
              />
              <TextField
                label="Password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isSignUp ? 'new-password' : 'current-password'}
                helperText={isSignUp ? 'At least 6 characters.' : undefined}
                required
                fullWidth
                disabled={disabled}
              />

              {error && (
                <Alert severity="error" role="alert">
                  {error}
                </Alert>
              )}

              <Button
                type="submit"
                variant="contained"
                size="large"
                disabled={disabled || email.trim() === '' || password === ''}
                startIcon={
                  busy === 'form' ? <CircularProgress size={16} color="inherit" /> : undefined
                }
              >
                {isSignUp ? 'Create account' : 'Sign in'}
              </Button>
            </Stack>

            <Button
              variant="text"
              onClick={() => {
                setMode(isSignUp ? 'signIn' : 'signUp');
                setError(null);
              }}
              disabled={disabled}
            >
              {isSignUp ? 'Already have an account? Sign in' : 'New here? Create an account'}
            </Button>
          </Stack>
        </CardContent>
      </Card>
      {isEmulator && (
        <Typography variant="body2" color="text.secondary">
          Local Firebase Auth emulator: accounts are test-only, and Google sign-in shows the
          emulator&apos;s fake account picker.
        </Typography>
      )}
    </Stack>
  );
}
