/**
 * Auto-favourites flag — account-bound (user_settings.auto_favorites), so the choice follows
 * the user across devices and is also read by the server-side scheduled scanner.
 */
import { supabase } from "@/integrations/supabase/client";

export async function getAutoFavorites(): Promise<boolean> {
  const { data } = await supabase.from("user_settings").select("auto_favorites").maybeSingle();
  return Boolean((data as { auto_favorites?: boolean } | null)?.auto_favorites);
}

export async function setAutoFavorites(on: boolean): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return;
  await supabase
    .from("user_settings")
    .upsert({ user_id: userId, auto_favorites: on, updated_at: new Date().toISOString() } as never, { onConflict: "user_id" });
}
