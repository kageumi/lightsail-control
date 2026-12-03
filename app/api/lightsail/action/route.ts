import {
  executeInstanceAction,
  isValidInstanceName,
  isValidRegion,
  jsonNoStore,
  lightsailErrorResponse,
} from "@/lib/lightsail/client"
import type { LightsailAction } from "@/lib/lightsail/types"

export const dynamic = "force-dynamic"

const ALLOWED_ACTIONS = new Set<LightsailAction>(["stop", "start", "reboot"])

export async function POST(request: Request) {
  let rawPayload: unknown
  try {
    rawPayload = await request.json()
  } catch {
    return jsonNoStore({ error: "请求体必须是合法的 JSON", code: "BAD_REQUEST" }, 400)
  }

  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return jsonNoStore({ error: "请求体必须是 JSON 对象", code: "BAD_REQUEST" }, 400)
  }

  const payload = rawPayload as Record<string, unknown>
  const region = typeof payload.region === "string" ? payload.region.trim() : ""
  const instanceName =
    typeof payload.instanceName === "string" ? payload.instanceName.trim() : ""
  const action = typeof payload.action === "string" ? payload.action.trim() : ""

  if (
    !isValidRegion(region) ||
    !isValidInstanceName(instanceName) ||
    !ALLOWED_ACTIONS.has(action as LightsailAction)
  ) {
    return jsonNoStore(
      {
        error: "参数错误：需要有效的 region、instanceName 和 action (stop/start/reboot)",
        code: "BAD_REQUEST",
      },
      400
    )
  }

  try {
    const result = await executeInstanceAction(
      region,
      instanceName,
      action as LightsailAction
    )
    return jsonNoStore({ ok: true, action, operations: result.operations })
  } catch (err) {
    return lightsailErrorResponse(err, "执行实例操作失败")
  }
}
