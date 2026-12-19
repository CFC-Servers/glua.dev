export interface GithubUser {
  id: number;
  login: string;
}

export function githubAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  });

  return `https://github.com/login/oauth/authorize?${params}`;
}

export async function exchangeCodeForToken(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
): Promise<string | null> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
  });

  if (!response.ok) {
    console.error(`[auth] github token exchange failed: HTTP ${response.status}`);
    return null;
  }

  const data = await response.json<{ access_token?: string; error?: string }>();

  if (!data.access_token) {
    console.error(`[auth] github token exchange rejected: ${data.error ?? "no access_token in response"}`);
    return null;
  }

  return data.access_token;
}

export async function fetchGithubUser(accessToken: string): Promise<GithubUser | null> {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/vnd.github+json",
      // GitHub's API rejects requests without a User-Agent
      "User-Agent": "glua.dev",
    },
  });

  if (!response.ok) {
    console.error(`[auth] github user fetch failed: HTTP ${response.status}`);
    return null;
  }

  const data = await response.json<{ id?: number; login?: string }>();
  if (typeof data.id !== "number" || typeof data.login !== "string") return null;

  return { id: data.id, login: data.login };
}
