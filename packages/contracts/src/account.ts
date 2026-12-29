export interface AccountSession {
  userId: string;
  username: string;
  displayName: string;
  avatarDataUrl?: string;
  kind: "local" | "guest" | "remote";
}

export interface Credentials {
  username: string;
  password: string;
}

export interface ProfileUpdate {
  displayName?: string;
  avatarDataUrl?: string | null;
}

export interface PasswordChange {
  oldPassword: string;
  newPassword: string;
}

export interface AccountHostService {
  login(req: Credentials): Promise<AccountSession>;
  register(req: Credentials & { displayName?: string }): Promise<AccountSession>;
  logout(): Promise<void>;
  current(): Promise<AccountSession | null>;
  updateProfile(req: ProfileUpdate): Promise<AccountSession>;
  changePassword(req: PasswordChange): Promise<void>;
}

/** 服务端可替换的认证后端（LocalAuthProvider / RemoteAuthProvider）。 */
export interface AuthProvider {
  login(req: Credentials): Promise<AccountSession>;
  register(req: Credentials & { displayName?: string }): Promise<AccountSession>;
  logout(): Promise<void>;
  getSession(): Promise<AccountSession | null>;
  updateProfile(req: ProfileUpdate): Promise<AccountSession>;
  changePassword(req: PasswordChange): Promise<void>;
}
