"use client"

import * as React from "react"
import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes"

function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      {...props}
    >
      <EnforceSystemTheme />
      {children}
    </NextThemesProvider>
  )
}

function EnforceSystemTheme() {
  const { theme, setTheme } = useTheme()

  React.useEffect(() => {
    if (theme !== "system") {
      setTheme("system")
    }
  }, [theme, setTheme])

  return null
}

export { ThemeProvider }
