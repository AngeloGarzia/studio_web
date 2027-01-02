import type React from "react";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider } from "../src/lib/auth";
import { LocaleProvider } from "../src/lib/locale";

export function Providers({ children, route = "/" }: { children: React.ReactNode; route?: string }) {
  return (
    <LocaleProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      </AuthProvider>
    </LocaleProvider>
  );
}

export function renderApp(ui: React.ReactElement, route = "/") {
  return render(ui, { wrapper: ({ children }) => <Providers route={route}>{children}</Providers> });
}
