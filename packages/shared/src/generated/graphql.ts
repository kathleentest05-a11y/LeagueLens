export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
export type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
export type MakeOptional<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]?: Maybe<T[SubKey]> };
export type MakeMaybe<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]: Maybe<T[SubKey]> };
export type MakeEmpty<T extends { [key: string]: unknown }, K extends keyof T> = { [_ in K]?: never };
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
  DateTime: { input: any; output: any; }
  JSON: { input: any; output: any; }
};

export type Alert = {
  __typename?: 'Alert';
  acknowledgedAt: Maybe<Scalars['DateTime']['output']>;
  createdAt: Scalars['DateTime']['output'];
  id: Scalars['ID']['output'];
  message: Scalars['String']['output'];
  player: Maybe<Player>;
  resolvedAt: Maybe<Scalars['DateTime']['output']>;
  severity: AlertSeverity;
  slotPosition: Maybe<Scalars['String']['output']>;
  status: AlertStatus;
  type: AlertType;
};

export type AlertPreferencesInput = {
  enableEmail: InputMaybe<Scalars['Boolean']['input']>;
  enablePush: InputMaybe<Scalars['Boolean']['input']>;
};

export enum AlertSeverity {
  Critical = 'critical',
  High = 'high',
  Low = 'low',
  Medium = 'medium'
}

export enum AlertStatus {
  Acknowledged = 'acknowledged',
  Open = 'open',
  Resolved = 'resolved'
}

export enum AlertType {
  ByeWeekStarter = 'bye_week_starter',
  EmptyStarterSlot = 'empty_starter_slot',
  InjuredStarter = 'injured_starter',
  LineupLockApproaching = 'lineup_lock_approaching',
  QuestionableStarter = 'questionable_starter',
  SyncStale = 'sync_stale'
}

export enum ConnectionStatus {
  Connected = 'connected',
  Error = 'error',
  Syncing = 'syncing'
}

export type Dashboard = {
  __typename?: 'Dashboard';
  lastSyncedAt: Maybe<Scalars['DateTime']['output']>;
  openAlertCount: Scalars['Int']['output'];
  teams: Array<TeamCard>;
};

export type DashboardFilter = {
  sport: InputMaybe<Sport>;
  status: InputMaybe<ConnectionStatus>;
};

export type Health = {
  __typename?: 'Health';
  service: Scalars['String']['output'];
  status: Scalars['String']['output'];
  version: Scalars['String']['output'];
};

export enum InjuryStatus {
  Doubtful = 'doubtful',
  Healthy = 'healthy',
  Ir = 'ir',
  Out = 'out',
  Questionable = 'questionable'
}

export type Matchup = {
  __typename?: 'Matchup';
  awayScore: Maybe<Scalars['Float']['output']>;
  awayTeam: Maybe<Team>;
  homeScore: Maybe<Scalars['Float']['output']>;
  homeTeam: Team;
  id: Scalars['ID']['output'];
  state: MatchupState;
  week: Scalars['Int']['output'];
};

export enum MatchupState {
  Final = 'final',
  Live = 'live',
  Pre = 'pre'
}

export type Mutation = {
  __typename?: 'Mutation';
  acknowledgeAlert: Alert;
  connectSleeper: ProviderConnection;
  deleteLeague: Scalars['Boolean']['output'];
  disconnectProvider: Scalars['Boolean']['output'];
  refreshLeague: SyncResult;
  updateAlertPreferences: User;
};

export type MutationAcknowledgeAlertArgs = {
  alertId: Scalars['ID']['input'];
};

export type MutationConnectSleeperArgs = {
  username: Scalars['String']['input'];
};

export type MutationDeleteLeagueArgs = {
  leagueId: Scalars['ID']['input'];
};

export type MutationDisconnectProviderArgs = {
  connectionId: Scalars['ID']['input'];
};

export type MutationRefreshLeagueArgs = {
  leagueId: Scalars['ID']['input'];
};

export type MutationUpdateAlertPreferencesArgs = {
  input: AlertPreferencesInput;
};

export type Player = {
  __typename?: 'Player';
  byeWeek: Maybe<Scalars['Int']['output']>;
  fullName: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  injuryStatus: InjuryStatus;
  position: Scalars['String']['output'];
  proTeam: Maybe<Scalars['String']['output']>;
  sport: Sport;
};

export enum Provider {
  Csv = 'csv',
  Sleeper = 'sleeper'
}

export type ProviderConnection = {
  __typename?: 'ProviderConnection';
  createdAt: Scalars['DateTime']['output'];
  handle: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lastSyncAt: Maybe<Scalars['DateTime']['output']>;
  leagues: Array<League>;
  provider: Provider;
  status: ConnectionStatus;
};

export type Query = {
  __typename?: 'Query';
  alerts: Array<Alert>;
  dashboard: Dashboard;
  health: Health;
  me: Maybe<User>;
  team: Maybe<TeamDetail>;
};

export type QueryAlertsArgs = {
  status: InputMaybe<AlertStatus>;
};

export type QueryDashboardArgs = {
  filter: InputMaybe<DashboardFilter>;
};

export type QueryTeamArgs = {
  id: Scalars['ID']['input'];
};

export type RosterSlot = {
  __typename?: 'RosterSlot';
  id: Scalars['ID']['output'];
  player: Maybe<Player>;
  slotPosition: Scalars['String']['output'];
  slotType: SlotType;
};

export enum SlotType {
  Bench = 'bench',
  Ir = 'ir',
  Starter = 'starter'
}

export enum Sport {
  Nba = 'nba',
  Nfl = 'nfl'
}

export type SyncResult = {
  __typename?: 'SyncResult';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
  syncState: SyncState;
};

export type SyncState = {
  __typename?: 'SyncState';
  canRefresh: Scalars['Boolean']['output'];
  isStale: Scalars['Boolean']['output'];
  lastSyncAt: Maybe<Scalars['DateTime']['output']>;
  refreshCooldownSeconds: Maybe<Scalars['Int']['output']>;
};

export type Team = {
  __typename?: 'Team';
  alerts: Array<Alert>;
  awayMatchups?: never;
  id: Scalars['ID']['output'];
  isMine: Scalars['Boolean']['output'];
  losses: Scalars['Int']['output'];
  ownerName: Scalars['String']['output'];
  pointsAgainst: Scalars['Float']['output'];
  pointsFor: Scalars['Float']['output'];
  rosterSlots: Array<RosterSlot>;
  teamName: Scalars['String']['output'];
  ties: Scalars['Int']['output'];
  wins: Scalars['Int']['output'];
};

export type TeamCard = {
  __typename?: 'TeamCard';
  alerts: Array<Alert>;
  league: League;
  matchup: Maybe<Matchup>;
  syncState: SyncState;
  team: Team;
};

export type TeamDetail = {
  __typename?: 'TeamDetail';
  league: League;
  matchup: Maybe<Matchup>;
  recentMatchups: Array<Matchup>;
  standings: Array<Team>;
  team: Team;
};

export type User = {
  __typename?: 'User';
  connections: Array<ProviderConnection>;
  createdAt: Scalars['DateTime']['output'];
  displayName: Maybe<Scalars['String']['output']>;
  email: Scalars['String']['output'];
  id: Scalars['ID']['output'];
};

export type League = {
  __typename?: 'League';
  currentWeek: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  lastSyncAt: Maybe<Scalars['DateTime']['output']>;
  name: Scalars['String']['output'];
  season: Scalars['String']['output'];
  source: Provider;
  sport: Sport;
  teams: Array<Team>;
  totalTeams: Scalars['Int']['output'];
};
