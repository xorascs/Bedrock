// Minimal ambient declarations so tsc typechecks imported server/app modules together in @bedrock/mcp.
declare global {
  interface Env {
    ACCESS_TEAM_DOMAIN?: string
    ACCESS_AUD?: string
  }
}

export {}
