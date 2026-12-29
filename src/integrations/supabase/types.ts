export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      active_setups: {
        Row: {
          asset_type: string
          created_at: string
          direction: string
          entry: number
          id: string
          ltf: string
          matrix: string
          mode: string
          pyth_symbol: string | null
          rr: number
          score: number
          setup_key: string
          stop_loss: number
          symbol: string
          tp1: number
          tp2: number
          updated_at: string
          user_id: string
          win_rate: number
        }
        Insert: {
          asset_type?: string
          created_at?: string
          direction: string
          entry: number
          id?: string
          ltf: string
          matrix: string
          mode: string
          pyth_symbol?: string | null
          rr?: number
          score: number
          setup_key: string
          stop_loss: number
          symbol: string
          tp1: number
          tp2: number
          updated_at?: string
          user_id: string
          win_rate?: number
        }
        Update: {
          asset_type?: string
          created_at?: string
          direction?: string
          entry?: number
          id?: string
          ltf?: string
          matrix?: string
          mode?: string
          pyth_symbol?: string | null
          rr?: number
          score?: number
          setup_key?: string
          stop_loss?: number
          symbol?: string
          tp1?: number
          tp2?: number
          updated_at?: string
          user_id?: string
          win_rate?: number
        }
        Relationships: []
      }
      analysis_cache: {
        Row: {
          computed_at: string
          id: number
          mode: string
          payload: Json
          symbol: string
          timeframe: string
        }
        Insert: {
          computed_at?: string
          id?: number
          mode: string
          payload: Json
          symbol: string
          timeframe: string
        }
        Update: {
          computed_at?: string
          id?: number
          mode?: string
          payload?: Json
          symbol?: string
          timeframe?: string
        }
        Relationships: []
      }
      ohlcv_cache: {
        Row: {
          close: number
          created_at: string
          exchange: string
          high: number
          id: number
          low: number
          open: number
          symbol: string
          timeframe: string
          ts: string
          volume: number
        }
        Insert: {
          close: number
          created_at?: string
          exchange: string
          high: number
          id?: number
          low: number
          open: number
          symbol: string
          timeframe: string
          ts: string
          volume?: number
        }
        Update: {
          close?: number
          created_at?: string
          exchange?: string
          high?: number
          id?: number
          low?: number
          open?: number
          symbol?: string
          timeframe?: string
          ts?: string
          volume?: number
        }
        Relationships: []
      }
      pyth_cache: {
        Row: {
          asset_type: string
          confidence: number | null
          id: number
          price: number
          symbol: string
          ts: string
        }
        Insert: {
          asset_type: string
          confidence?: number | null
          id?: number
          price: number
          symbol: string
          ts?: string
        }
        Update: {
          asset_type?: string
          confidence?: number | null
          id?: number
          price?: number
          symbol?: string
          ts?: string
        }
        Relationships: []
      }
      scan_cache: {
        Row: {
          cache_key: string
          created_at: string
          found: boolean
          id: string
          matrix: string
          mode: string
          payload: Json | null
          scanned_at: string
          symbol: string
          updated_at: string
        }
        Insert: {
          cache_key: string
          created_at?: string
          found?: boolean
          id?: string
          matrix: string
          mode: string
          payload?: Json | null
          scanned_at?: string
          symbol: string
          updated_at?: string
        }
        Update: {
          cache_key?: string
          created_at?: string
          found?: boolean
          id?: string
          matrix?: string
          mode?: string
          payload?: Json | null
          scanned_at?: string
          symbol?: string
          updated_at?: string
        }
        Relationships: []
      }
      trade_journal: {
        Row: {
          closed_at: string | null
          created_at: string
          direction: string
          entry_price: number | null
          id: string
          matrix_score: number | null
          mode: string
          notes: string | null
          payload: Json | null
          r_multiple: number | null
          status: string
          stop_loss: number | null
          symbol: string
          tp1: number | null
          tp2: number | null
          user_id: string
        }
        Insert: {
          closed_at?: string | null
          created_at?: string
          direction: string
          entry_price?: number | null
          id?: string
          matrix_score?: number | null
          mode?: string
          notes?: string | null
          payload?: Json | null
          r_multiple?: number | null
          status?: string
          stop_loss?: number | null
          symbol: string
          tp1?: number | null
          tp2?: number | null
          user_id: string
        }
        Update: {
          closed_at?: string | null
          created_at?: string
          direction?: string
          entry_price?: number | null
          id?: string
          matrix_score?: number | null
          mode?: string
          notes?: string | null
          payload?: Json | null
          r_multiple?: number | null
          status?: string
          stop_loss?: number | null
          symbol?: string
          tp1?: number | null
          tp2?: number | null
          user_id?: string
        }
        Relationships: []
      }
      live_pattern_memory_outcomes: {
        Row: {
          created_at: string
          direction: string
          entry_pd_zone: string
          entry_price: number
          exit_price: number
          filled_at: string
          htf_pd_qualified: boolean
          id: string
          ltf_confirmation: string
          matrix: string
          mode: string
          outcome: string
          poi_type: string
          r_multiple: number
          resolved_at: string
          setup_id: string
          setup_model: string
          symbol: string
          user_id: string
        }
        Insert: {
          created_at?: string
          direction: string
          entry_pd_zone: string
          entry_price: number
          exit_price: number
          filled_at: string
          htf_pd_qualified: boolean
          id?: string
          ltf_confirmation: string
          matrix: string
          mode: string
          outcome: string
          poi_type: string
          r_multiple: number
          resolved_at: string
          setup_id: string
          setup_model: string
          symbol: string
          user_id: string
        }
        Update: {
          created_at?: string
          direction?: string
          entry_pd_zone?: string
          entry_price?: number
          exit_price?: number
          filled_at?: string
          htf_pd_qualified?: boolean
          id?: string
          ltf_confirmation?: string
          matrix?: string
          mode?: string
          outcome?: string
          poi_type?: string
          r_multiple?: number
          resolved_at?: string
          setup_id?: string
          setup_model?: string
          symbol?: string
          user_id?: string
        }
        Relationships: []
      }
      user_settings: {
        Row: {
          auto_favorites: boolean
          fib_max: number
          fib_min: number
          london_kz: string
          mode: string
          news_blackout: boolean
          ny_kz: string
          updated_at: string
          user_id: string
          verify_sl_liquidity: boolean
          volume_multiplier: number
        }
        Insert: {
          auto_favorites?: boolean
          fib_max?: number
          fib_min?: number
          london_kz?: string
          mode?: string
          news_blackout?: boolean
          ny_kz?: string
          updated_at?: string
          user_id: string
          verify_sl_liquidity?: boolean
          volume_multiplier?: number
        }
        Update: {
          auto_favorites?: boolean
          fib_max?: number
          fib_min?: number
          london_kz?: string
          mode?: string
          news_blackout?: boolean
          ny_kz?: string
          updated_at?: string
          user_id?: string
          verify_sl_liquidity?: boolean
          volume_multiplier?: number
        }
        Relationships: []
      }
      watchlist_assets: {
        Row: {
          asset_type: string
          created_at: string
          favorite: boolean
          id: string
          list_name: string
          symbol: string
          user_id: string
        }
        Insert: {
          asset_type: string
          created_at?: string
          favorite?: boolean
          id?: string
          list_name?: string
          symbol: string
          user_id: string
        }
        Update: {
          asset_type?: string
          created_at?: string
          favorite?: boolean
          id?: string
          list_name?: string
          symbol?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
