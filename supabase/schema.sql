-- ==============================================================================
-- CropDoc Supabase Schema: Kisan Profile, Scans & Cloud Persistence
-- Idempotent script: safe to re-run in the Supabase SQL Editor.
-- ==============================================================================

-- Ensure schema & table privileges exist for Supabase API roles
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- 1. Create Kisan Profiles Table
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name TEXT,
    email TEXT,
    avatar_url TEXT,
    state TEXT DEFAULT 'Punjab',
    district TEXT DEFAULT 'Ludhiana',
    village TEXT,
    preferred_crops TEXT[] DEFAULT ARRAY['Wheat', 'Paddy / Rice'],
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- Add village column safely when upgrading an existing table
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS village TEXT;

-- Grant authenticated users access to profiles (enforced by RLS below)
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

-- Enable RLS for profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own profile" ON public.profiles;
CREATE POLICY "Users can view their own profile"
    ON public.profiles FOR SELECT
    TO authenticated
    USING ((select auth.uid()) = id);

DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
CREATE POLICY "Users can insert their own profile"
    ON public.profiles FOR INSERT
    TO authenticated
    WITH CHECK ((select auth.uid()) = id);

DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
    ON public.profiles FOR UPDATE
    TO authenticated
    USING ((select auth.uid()) = id)
    WITH CHECK ((select auth.uid()) = id);

-- 2. Create Scans Table
CREATE TABLE IF NOT EXISTS public.scans (
    id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    timestamp BIGINT NOT NULL,
    image_url TEXT,
    image_thumbnail TEXT,
    diagnosis JSONB NOT NULL,
    severity TEXT NOT NULL,
    severity_gauge TEXT,
    tanki_quick_dose TEXT,
    advisory JSONB NOT NULL,
    weather_snapshot JSONB,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- Index for fast user query ordering
CREATE INDEX IF NOT EXISTS idx_scans_user_timestamp ON public.scans(user_id, timestamp DESC);

-- Grant authenticated users access to scans (enforced by RLS below)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scans TO authenticated;
GRANT ALL ON TABLE public.scans TO service_role;

-- Enable RLS for scans
ALTER TABLE public.scans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own scans" ON public.scans;
CREATE POLICY "Users can view their own scans"
    ON public.scans FOR SELECT
    TO authenticated
    USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert their own scans" ON public.scans;
CREATE POLICY "Users can insert their own scans"
    ON public.scans FOR INSERT
    TO authenticated
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can update their own scans" ON public.scans;
CREATE POLICY "Users can update their own scans"
    ON public.scans FOR UPDATE
    TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can delete their own scans" ON public.scans;
CREATE POLICY "Users can delete their own scans"
    ON public.scans FOR DELETE
    TO authenticated
    USING ((select auth.uid()) = user_id);

-- 3. Trigger for Automatic Profile Creation on Google Sign-In
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.profiles (id, full_name, email, avatar_url)
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', 'Kisan Brother'),
        NEW.email,
        NEW.raw_user_meta_data->>'avatar_url'
    )
    ON CONFLICT (id) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        avatar_url = EXCLUDED.avatar_url,
        updated_at = NOW();
    RETURN NEW;
END;
$$;

-- Trigger functions should not be directly callable over Data API RPC
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. Storage Bucket Configuration for Leaf Photos
INSERT INTO storage.buckets (id, name, public)
VALUES ('scans', 'scans', true)
ON CONFLICT (id) DO NOTHING;

-- Storage RLS: Anyone can view public scan images
DROP POLICY IF EXISTS "Public leaf scan image read access" ON storage.objects;
CREATE POLICY "Public leaf scan image read access"
    ON storage.objects FOR SELECT
    USING (bucket_id = 'scans');

-- Storage RLS: Authenticated users can only upload/modify/delete inside their own <userId>/ folder
DROP POLICY IF EXISTS "Authenticated user leaf scan upload" ON storage.objects;
CREATE POLICY "Authenticated user leaf scan upload"
    ON storage.objects FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id = 'scans' AND
        (storage.foldername(name))[1] = (select auth.uid())::text
    );

DROP POLICY IF EXISTS "Authenticated user leaf scan update" ON storage.objects;
CREATE POLICY "Authenticated user leaf scan update"
    ON storage.objects FOR UPDATE
    TO authenticated
    USING (
        bucket_id = 'scans' AND
        (storage.foldername(name))[1] = (select auth.uid())::text
    )
    WITH CHECK (
        bucket_id = 'scans' AND
        (storage.foldername(name))[1] = (select auth.uid())::text
    );

DROP POLICY IF EXISTS "Authenticated user leaf scan delete" ON storage.objects;
CREATE POLICY "Authenticated user leaf scan delete"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
        bucket_id = 'scans' AND
        (storage.foldername(name))[1] = (select auth.uid())::text
    );
