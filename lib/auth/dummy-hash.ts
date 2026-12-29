/**
 * A real bcrypt hash of a random value. Comparing against it takes as long as a real check, so the response time does
 * not show whether an email has a login. Used by staff and portal sign-in.
 */
export const DUMMY_HASH = "$2b$12$4zCekVeWTRjaLi43NxQNoOPfuHf2EDQolrwnLBdssPE.XlBUl1AXa";
