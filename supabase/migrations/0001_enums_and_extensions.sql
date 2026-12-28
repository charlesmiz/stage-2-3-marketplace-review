-- =============================================================================
-- Migration 0001: Extensions, Domain Enums, and Shared Trigger Helpers
-- Project: ZOGBEM (Phase 1 — Ilorin Okada Ride-Request Marketplace)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Application user roles
DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('customer', 'rider', 'admin');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Account lifecycle status
DO $$ BEGIN
  CREATE TYPE public.account_status AS ENUM ('active', 'suspended', 'deactivated');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Rider onboarding and approval states
DO $$ BEGIN
  CREATE TYPE public.rider_approval_status AS ENUM (
    'pending_approval',
    'approved',
    'rejected',
    'suspended'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Admin-issued rider invitation states
DO $$ BEGIN
  CREATE TYPE public.invitation_status AS ENUM (
    'pending',
    'redeemed',
    'revoked',
    'expired'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Ride request lifecycle states (Phase 1 schema foundation; workflow built in Stage 2+)
DO $$ BEGIN
  CREATE TYPE public.ride_request_status AS ENUM (
    'draft',
    'open',
    'negotiating',
    'agreed',
    'rider_en_route',
    'in_progress',
    'completed',
    'cancelled',
    'expired'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Fare negotiation offer states
DO $$ BEGIN
  CREATE TYPE public.offer_status AS ENUM (
    'pending',
    'accepted',
    'declined',
    'countered',
    'withdrawn',
    'expired'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Party making an offer
DO $$ BEGIN
  CREATE TYPE public.offer_actor_type AS ENUM ('customer', 'rider');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Rider dispatch notification states
DO $$ BEGIN
  CREATE TYPE public.notification_status AS ENUM (
    'queued',
    'sent',
    'viewed',
    'responded',
    'expired'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Feedback subject categories
DO $$ BEGIN
  CREATE TYPE public.feedback_subject_type AS ENUM (
    'rider',
    'customer',
    'trip',
    'app'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Shared trigger to maintain updated_at timestamps
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;
