import phoneUtils from "intl-tel-input/utils";
import countries from "intl-tel-input/data";

const LOCAL_PHONE_ERROR = "Enter a valid 10-digit Indian phone number without a country code (e.g. 9876543210), or add +91 before it (e.g. +919876543210).";
const INDIA_PHONE_ERROR = "Enter a valid 10-digit Indian phone number after +91 (e.g. +919876543210).";
const INTERNATIONAL_PHONE_ERROR = "Enter a valid international phone number for its country code (e.g. +12125550199 or +447911123456).";

function getInternationalPhoneError(phone) {
  const internationalDigits = phone.slice(1);
  const country = countries
    .filter(({ dialCode }) => internationalDigits.startsWith(dialCode))
    .sort((left, right) =>
      right.dialCode.length - left.dialCode.length
      || left.priority - right.priority)[0];
  if (!country) return "";

  const example = phoneUtils.getExampleNumber(country.iso2, "MOBILE", "E164");
  const expectedNationalDigits = example.replace(/\D/g, "").length - country.dialCode.length;
  const enteredNationalDigits = internationalDigits.length - country.dialCode.length;
  const countryName = new Intl.DisplayNames(["en"], { type: "region" })
    .of(country.iso2.toUpperCase()) || "international";
  if (expectedNationalDigits === enteredNationalDigits) {
    return `Enter a valid ${countryName} phone number. It must contain exactly ${expectedNationalDigits} digits after +${country.dialCode}. Example: ${example}.`;
  }

  return `Enter a valid ${countryName} phone number with exactly ${expectedNationalDigits} digits after +${country.dialCode}. You entered ${enteredNationalDigits} digits.`;
}

export function validateGenericCrmInlinePhone(value) {
  const phone = String(value || "").trim();
  if (!phone) return "";
  const invalidCharacter = Array.from(phone).find(
    (character, index) =>
      !/\d/.test(character) && !(character === "+" && index === 0),
  );
  if (invalidCharacter) {
    if (invalidCharacter === "+") {
      return "The + symbol is allowed only at the beginning of a phone number.";
    }
    const characterNames = {
      ".": "The dot (.)",
      "#": "The hash symbol (#)",
      ",": "A comma (,)",
      "-": "A hyphen (-)",
      " ": "A space",
    };
    const characterName = characterNames[invalidCharacter]
      || (/\s/.test(invalidCharacter)
        ? "Whitespace"
        : /[a-z]/i.test(invalidCharacter)
          ? `The letter "${invalidCharacter}"`
          : `The character "${invalidCharacter}"`);
    return `${characterName} is not allowed in phone numbers. Enter digits only, with an optional + at the beginning.`;
  }

  const hasCountryCode = phone.startsWith("+");
  const digitCount = hasCountryCode ? phone.length - 1 : phone.length;
  if (!hasCountryCode) {
    return digitCount === 10 && phoneUtils.isValidNumberPrecise(phone, "in")
      ? ""
      : LOCAL_PHONE_ERROR;
  }
  if (digitCount < 7 || digitCount > 15) {
    return getInternationalPhoneError(phone)
      || "Phone number must contain 7 to 15 digits.";
  }
  if (!phoneUtils.isValidNumberPrecise(phone)) {
    return getInternationalPhoneError(phone)
      || (phone.startsWith("+91") ? INDIA_PHONE_ERROR : INTERNATIONAL_PHONE_ERROR);
  }
  return "";
}
