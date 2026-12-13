export function emptyNewUser() {
  return {
    username: '',
    password: '',
    last_name: '',
    first_name: '',
    middle_name: '',
    email: '',
    phone: '',
    position: '',
    type_id: null,
    organization_id: null,
    company_id: null
  };
}

// Продление токена внутри того же сеанса не сбрасывает открытую карточку.
export function userCreationSession(auth) {
  const user = auth.userPayload;
  return JSON.stringify([!!auth.token, user?.sid, user?.session_user_id, user?.user_id,
    user?.impersonated_by, auth.impersonation?.id]);
}
