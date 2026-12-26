import type { FactRecord, Props, ThemeTokens } from "@sektor/core";
import { createContext, useContext } from "react";

export interface FormState { props: Props; bindings: Record<string, string> }
export interface FormContextValue extends FormState {
  update: (change: (state: FormState) => FormState) => void;
  facts: FactRecord[];
  theme: ThemeTokens | null;
  /** Facts can be inserted and bound in page sections, not in module records. */
  bindable: boolean;
  /** Messages keyed by pointer. */
  errors: Record<string, string>;
  disabled: boolean;
  /** The locale being edited when the site has more than one. Text fields then read and write `$i18n` maps. */
  locale?: { code: string; defaultCode: string; multi: boolean } | null;
}
export const FormContext = createContext<FormContextValue | null>(null);
export function useForm(): FormContextValue {
  const value = useContext(FormContext);
  if (!value) throw new Error("Field controls must be used inside a FieldForm");
  return value;
}
