import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiPut } from "./api";
import type { Taste } from "./types";

/** What the taste picker edits (components/TastePicker.tsx; backend lib/taste.ts). */
export type TasteChoice = Pick<Taste, "genres" | "languages" | "services">;

export const NO_TASTE: TasteChoice = { genres: [], languages: [], services: [] };

/** Saves the viewer's taste (`PUT /auth/me/taste`) and brings everything that depends on it up to
 * date: their profile, Home's section order and For you. */
export function useSaveTaste() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (choice: TasteChoice) => apiPut<{ taste: Taste }>("/auth/me/taste", choice),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["me"] });
      queryClient.invalidateQueries({ queryKey: ["feed"] });
      queryClient.invalidateQueries({ queryKey: ["for-you"] });
    },
  });
}
