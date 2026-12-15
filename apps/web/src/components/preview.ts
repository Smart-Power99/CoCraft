import { createContext } from "react";
export type Preview = { name: string; url?: string; text?: string };
export const OpenPreview = createContext<((item: Preview) => void) | null>(null);
