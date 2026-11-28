import { Check, Circle } from "lucide-react";
import { getPasswordRequirements, getPasswordStrength } from "../services/passwordPolicy.js";

type PasswordStrengthProps = {
  password: string;
  id?: string;
};

export function PasswordStrength({ password, id }: PasswordStrengthProps) {
  const requirements = getPasswordRequirements(password);
  const strength = getPasswordStrength(password);
  const checks = [
    { key: "minLength", label: "At least 8 characters" },
    { key: "hasNumber", label: "A number" },
    { key: "hasSymbol", label: "A symbol (for example ! or @)" },
  ] as const;

  return (
    <div className="password-strength" id={id} aria-live="polite">
      {password && (
        <div className="password-strength-meter" aria-label={strength.label}>
          {Array.from({ length: 4 }, (_, index) => (
            <span
              key={index}
              className={`password-strength-segment ${index < strength.score ? `is-level-${strength.score}` : ""}`}
            />
          ))}
        </div>
      )}
      {password && <p className={`password-strength-label is-level-${strength.score}`}>{strength.label}</p>}
      {password && (
        <ul className="password-requirements">
          {checks.map((check) => {
            const met = requirements[check.key];
            return (
              <li key={check.key} className={met ? "is-met" : ""}>
                {met ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
                <span>{check.label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}