import { describe, expect, it } from "vitest";

import {
  formatAdminDay,
  formatAdminPercent,
  formatMoneyMinor,
  pageHref,
  parsePageParam,
  sanitizeSearchTerm,
  totalPagesFor,
} from "@/lib/admin/format";

describe("formatMoneyMinor", () => {
  it("renders NGN minor units with the naira sign", () => {
    expect(formatMoneyMinor(750000, "NGN")).toBe("₦7,500.00");
    expect(formatMoneyMinor(0, "NGN")).toBe("₦0.00");
    expect(formatMoneyMinor(99, null)).toBe("₦0.99");
  });

  it("renders other currencies with their code", () => {
    expect(formatMoneyMinor(123456, "USD")).toBe("USD 1,234.56");
  });

  it("renders a dash for missing amounts", () => {
    expect(formatMoneyMinor(null, "NGN")).toBe("—");
    expect(formatMoneyMinor(undefined, "NGN")).toBe("—");
  });
});

describe("formatAdminDay", () => {
  it("renders a date-only value with its weekday", () => {
    expect(formatAdminDay("2026-12-02")).toBe("Wed, 2 Dec 2026");
  });

  it("renders a dash for missing values", () => {
    expect(formatAdminDay(null)).toBe("—");
    expect(formatAdminDay(undefined)).toBe("—");
  });
});

describe("sanitizeSearchTerm", () => {
  it("strips LIKE wildcards and trims", () => {
    expect(sanitizeSearchTerm("  50%_off\\ ")).toBe("50off");
    expect(sanitizeSearchTerm("General Hospital")).toBe("General Hospital");
  });

  it("returns empty for unusable input", () => {
    expect(sanitizeSearchTerm(null)).toBe("");
    expect(sanitizeSearchTerm("%%%")).toBe("");
  });
});

describe("parsePageParam", () => {
  it("accepts positive integers", () => {
    expect(parsePageParam("3")).toBe(3);
  });

  it("falls back to page 1 for anything else", () => {
    expect(parsePageParam("0")).toBe(1);
    expect(parsePageParam("-2")).toBe(1);
    expect(parsePageParam("abc")).toBe(1);
    expect(parsePageParam(undefined)).toBe(1);
  });
});

describe("totalPagesFor", () => {
  it("never returns less than one page", () => {
    expect(totalPagesFor(0, 25)).toBe(1);
    expect(totalPagesFor(25, 25)).toBe(1);
    expect(totalPagesFor(26, 25)).toBe(2);
  });
});

describe("pageHref", () => {
  it("omits the page parameter on page 1", () => {
    expect(pageHref("/admin/tickets", { q: "A001" }, 1)).toBe("/admin/tickets?q=A001");
    expect(pageHref("/admin/tickets", {}, 1)).toBe("/admin/tickets");
  });

  it("keeps filters and adds the page when paging", () => {
    expect(pageHref("/admin/tickets", { q: "A001", status: "waiting" }, 3)).toBe(
      "/admin/tickets?q=A001&status=waiting&page=3",
    );
  });

  it("drops empty filter values", () => {
    expect(pageHref("/admin/tickets", { q: "", status: "waiting" }, 2)).toBe(
      "/admin/tickets?status=waiting&page=2",
    );
  });
});

describe("formatAdminPercent", () => {
  it("renders a rounded whole percentage", () => {
    expect(formatAdminPercent(3, 4)).toBe("75%");
    expect(formatAdminPercent(1, 3)).toBe("33%");
    expect(formatAdminPercent(0, 5)).toBe("0%");
    expect(formatAdminPercent(5, 5)).toBe("100%");
  });

  it("renders a dash when the denominator is empty or a side is missing", () => {
    expect(formatAdminPercent(0, 0)).toBe("—");
    expect(formatAdminPercent(null, 4)).toBe("—");
    expect(formatAdminPercent(3, null)).toBe("—");
    expect(formatAdminPercent(undefined, undefined)).toBe("—");
  });
});
