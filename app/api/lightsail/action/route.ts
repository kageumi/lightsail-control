import { NextResponse } from "next/server"

import {
  executeInstanceAction,
  isValidInstanceName,
  isValidRegion,
  LightsailApiError,
  MissingCredentialsError,
} from "@/lib/lightsail/client"
import type { LightsailAction } from "@/lib/lightsail/types"

export const dynamic = "force-dynamic"

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
}

const ALLOWED_ACTIONS = new Set<LightsailAction>(["stop", "start", "reboot"])

export async function POST(request: Request) {
  let payload: Record<string, unknown>
  try {
    payload = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json(
      { error: "请求体必须是合法的 JSON", code: "BAD_REQUEST" },
      { status: 400, headers: NO_STORE_HEADERS }
    )
  }

  const region = typeof payload.region === "string" ? payload.region.trim() : ""
  const instanceName =
    typeof payload.instanceName === "string" ? payload.instanceName.trim() : ""
  const action = typeof payload.action === "string" ? payload.action.trim() : ""

  if (
    !isValidRegion(region) ||
    !isValidInstanceName(instanceName) ||
    !ALLOWED_ACTIONS.has(action as LightsailAction)
  ) {
    return NextResponse.json(
      {
        error: "参数错误：需要有效的 region、instanceName 和 action (stop/start/reboot)",
        code: "BAD_REQUEST",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    )
  }

  try {
    const result = await executeInstanceAction(
      region,
      instanceName,
      action as LightsailAction
    )
    return NextResponse.json(
      { ok: true, action, operations: result.operations },
      { headers: NO_STORE_HEADERS }
    )
  } catch (err) {
    if (err instanceof MissingCredentialsError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE_HEADERS }
      )
    }
    if (err instanceof LightsailApiError) {
      return NextResponse.json(
        { error: err.message, code: err.awsCode },
        { status: err.status, headers: NO_STORE_HEADERS }
      )
    }
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "执行实例操作失败",
        code: "INTERNAL_ERROR",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    )
  }
}
