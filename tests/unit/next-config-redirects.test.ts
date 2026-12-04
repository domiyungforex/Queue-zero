import { expect, it } from "vitest";
import config from "../../next.config";

it("redirects legacy auth paths permanently to the real auth routes", async () => {
  const redirects = (await config.redirects?.()) ?? [];
  expect(redirects).toContainEqual({ source: "/auth/sign-in", destination: "/sign-in", permanent: true });
  expect(redirects).toContainEqual({ source: "/auth/sign-up", destination: "/sign-up", permanent: true });
  expect(redirects).toContainEqual({ source: "/auth/login", destination: "/sign-in", permanent: true });
  expect(redirects).toContainEqual({ source: "/demo", destination: "/dashboard", permanent: false });
});
