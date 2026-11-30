import { type NextRequest, NextResponse } from "next/server"

import {
  getInstance,
  isValidInstanceName,
  isValidRegion,
  LightsailApiError,
  MissingCredentialsError,
} from "@/lib/lightsail/client"

export const dynamic = "force-dynamic"

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
}

export async function GET(request: NextRequest) {
  const region = request.nextUrl.searchParams.get("region")?.trim() ?? ""
  const name = request.nextUrl.searchParams.get("name")?.trim() ?? ""

  if (!isValidRegion(region) || !isValidInstanceName(name)) {
    return NextResponse.json(
      { error: "缺少或无效的 region / name 参数", code: "BAD_REQUEST" },
      { status: 400, headers: NO_STORE_HEADERS }
    )
  }

  try {
    const instance = await getInstance(region, name)
    return NextResponse.json({ instance }, { headers: NO_STORE_HEADERS })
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
        error: err instanceof Error ? err.message : "获取实例状态失败",
        code: "INTERNAL_ERROR",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    )
  }
}
