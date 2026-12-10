-- Dip Desk: access for the owner's existing admin account only (Harsh Shiroiya).
insert into public.wds_access (user_id) values ('64209f8a-bce3-4f16-93ff-615b587cb15e') on conflict do nothing;
