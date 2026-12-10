-- Dip Desk: access for the owner's existing admin account only (shiroiya25, Darshit Shiroiya).
insert into public.wds_access (user_id) values ('e63e1954-c212-455a-9f8a-e8c220e68367') on conflict do nothing;
delete from public.wds_access where user_id <> 'e63e1954-c212-455a-9f8a-e8c220e68367';
