import { handleMcpHttp } from '../../mcp/http.mjs'

export const config = { maxDuration: 60 }

export default function handler(req, res) {
  return handleMcpHttp(req, res)
}
