import {expect, test} from "vitest";

import {guestHandout} from "./guest-edition.tsx";

test("guest handouts render entered text only and block scripts, active links and network loads", () => {
  const html = guestHandout("Review</title>\u202e", "A\u200b & B\r\n\r\n</p><script>alert(1)</script><img src='https://example.org'>");
  expect(html).toContain("<title>Review&lt;/title&gt;</title>");
  expect(html).toContain("<p>A &amp; B</p>\n<p>&lt;/p&gt;&lt;script&gt;");
  expect(html).toContain("default-src 'none'");
  expect(html).not.toMatch(/<(?:script|a|img|link|base|object|iframe)\b|[\u202e\u200b]/iu);
});

test("blank, control-only and over-limit text does not enable a guest export", () => {
  expect(guestHandout("  ", "body")).toBeNull();
  expect(guestHandout("title", "\u0000\u200b")).toBeNull();
  expect(guestHandout("title", "a".repeat(16_385))).toBeNull();
});
