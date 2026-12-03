import { type NextRequest } from "next/server"

import {
  getInstance,
  isValidInstanceName,
  isValidRegion,
  jsonNoStore,
  lightsailErrorResponse,
} from "@/lib/lightsail/client"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  const region = request.nextUrl.searchParams.get("region")?.trim() ?? ""
  const name = request.nextUrl.searchParams.get("name")?.trim() ?? ""

  if (!isValidRegion(region) || !isValidInstanceName(name)) {
    return jsonNoStore(
      { error: "缺少或无效的 region / name 参数", code: "BAD_REQUEST" },
      400
    )
  }

  try {
    const instance = await getInstance(region, name)
    return jsonNoStore({ instance })
  } catch (err) {
    return lightsailErrorResponse(err, "获取实例状态失败")
  }
}
