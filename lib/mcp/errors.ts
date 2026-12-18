// An error a tool reports to the assistant (as a tool result with isError),
// with a stable code it can act on. Never carries a token or a bank label.
export class McpToolError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "McpToolError";
  }
}
