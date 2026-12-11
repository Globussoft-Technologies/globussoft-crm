import { describe, expect, it } from "vitest";
import { validateGenericCrmInlinePhone } from "../utils/genericCrmInlinePhoneValidation";

describe("validateGenericCrmInlinePhone", () => {
  it("identifies a dot as the invalid character", () => {
    expect(validateGenericCrmInlinePhone("+20.1234567890")).toBe(
      "The dot (.) is not allowed in phone numbers. Enter digits only, with an optional + at the beginning.",
    );
  });

  it("identifies a hash symbol as the invalid character", () => {
    expect(validateGenericCrmInlinePhone("+2012#34567890")).toBe(
      "The hash symbol (#) is not allowed in phone numbers. Enter digits only, with an optional + at the beginning.",
    );
  });

  it.each([
    ["+91,1234567890", "A comma (,) is not allowed in phone numbers. Enter digits only, with an optional + at the beginning."],
    ["+91 1234567890", "A space is not allowed in phone numbers. Enter digits only, with an optional + at the beginning."],
    ["+91-1234567890", "A hyphen (-) is not allowed in phone numbers. Enter digits only, with an optional + at the beginning."],
    ["+201234567890d", "The letter \"d\" is not allowed in phone numbers. Enter digits only, with an optional + at the beginning."],
    ["+91@1234567890", "The character \"@\" is not allowed in phone numbers. Enter digits only, with an optional + at the beginning."],
    ["+91(1234567890", "The character \"(\" is not allowed in phone numbers. Enter digits only, with an optional + at the beginning."],
    ["91+1234567890", "The + symbol is allowed only at the beginning of a phone number."],
  ])("reports the specific problem in %s", (phone, message) => {
    expect(validateGenericCrmInlinePhone(phone)).toBe(message);
  });

  it("reports local and international length errors separately", () => {
    expect(validateGenericCrmInlinePhone("123456")).toBe(
      "Enter a valid 10-digit Indian phone number without a country code (e.g. 9876543210), or add +91 before it (e.g. +919876543210).",
    );
    expect(validateGenericCrmInlinePhone(`+${"1".repeat(16)}`)).toBe(
      "Enter a valid United States phone number with exactly 10 digits after +1. You entered 15 digits.",
    );
  });

  it("requires 10 local digits with or without the Indian +91 country code", () => {
    expect(validateGenericCrmInlinePhone("770980980934")).toBe(
      "Enter a valid 10-digit Indian phone number without a country code (e.g. 9876543210), or add +91 before it (e.g. +919876543210).",
    );
    expect(validateGenericCrmInlinePhone("+91770980980934")).toBe(
      "Enter a valid India phone number with exactly 10 digits after +91. You entered 12 digits.",
    );
    expect(validateGenericCrmInlinePhone("7709809809")).toBe("");
    expect(validateGenericCrmInlinePhone("+917709809809")).toBe("");
  });

  it.each([
    ["United States", "+12125550199"],
    ["United Kingdom", "+447911123456"],
    ["United Arab Emirates", "+971501234567"],
    ["Australia", "+61412345678"],
    ["Germany", "+4915123456789"],
    ["France", "+33612345678"],
    ["Japan", "+819012345678"],
    ["Brazil", "+5511987654321"],
  ])("accepts a valid %s number", (_country, phone) => {
    expect(validateGenericCrmInlinePhone(phone)).toBe("");
  });

  it("rejects a number whose national length does not match its country code", () => {
    expect(validateGenericCrmInlinePhone("+121255501999")).toBe(
      "Enter a valid United States phone number with exactly 10 digits after +1. You entered 11 digits.",
    );
    expect(validateGenericCrmInlinePhone("+44791112345")).toBe(
      "Enter a valid United Kingdom phone number with exactly 10 digits after +44. You entered 9 digits.",
    );
  });

  it("reports the exact missing digit count for an incomplete international number", () => {
    expect(validateGenericCrmInlinePhone("+44770090")).toBe(
      "Enter a valid United Kingdom phone number with exactly 10 digits after +44. You entered 6 digits.",
    );
  });

  it("explains a country-specific number-range failure when the digit count is correct", () => {
    expect(validateGenericCrmInlinePhone("+447700900123")).toBe(
      "Enter a valid United Kingdom phone number. It must contain exactly 10 digits after +44. Example: +447400123456.",
    );
  });

  it("accepts empty and valid inline values", () => {
    expect(validateGenericCrmInlinePhone("")).toBe("");
    expect(validateGenericCrmInlinePhone("9876543210")).toBe("");
    expect(validateGenericCrmInlinePhone("+919876543210")).toBe("");
    expect(validateGenericCrmInlinePhone("+14155550123")).toBe("");
  });
});
