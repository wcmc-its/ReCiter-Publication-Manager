import NextAuth from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials"
import { authenticate } from "../../../../controllers/authentication.controller";
import { findUserPermissions } from '../../../../services/db/userroles.service';
import {findOrcreateAdminUser,findOrProvisionPartnerUser,persistUserLogin,grantDefaultRolesToAdminUser,verifyOneTimeToken} from "../../../utils/samlUtils";
import { decrypt } from "../saml/crypto";
import { reciterConfig } from "../../../../config/local";
import { getCapabilities } from "../../../utils/constants";
import { parseJsonColumn, stripScopeColumns, viewAsActive, effectiveToken, viewAsSummary, nowSeconds } from "../../../utils/viewAs";
import { resolveViewAsTarget } from "../../../utils/viewAsServer";
import { canonicalCwid } from "../../../utils/canonicalCwid";

/*const authHandler = async (req, res) => {
    console.log('NextAuth handler called - Method:', req.method, 'URL:', req.url);
    await NextAuth(req, res, options);
};*/

const sleep = ms => new Promise(res => setTimeout(res, ms));

export const authOptions = {
	debug: true,
      providers: [
    CredentialsProvider({
      id: 'direct_login',
      name: 'ReCiter Publication Manager App',
      credentials: {
        username: { label: 'Username', type: 'text' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        console.log('Direct login authorize called with username:', credentials?.username);
        if (!credentials?.username || !credentials?.password) return null;

        const user = await authenticate(credentials);
        console.log('Direct login authenticate result:', user?.statusCode);
        if (user?.statusCode !== 200) return null;

        const adminUser = await findOrcreateAdminUser(
          credentials.username,
          credentials.email,
          credentials.firstName,
          credentials.lastName
        );
        // null = the username is not a CWID even after canonicalizing: deny cleanly.
        if (!adminUser) return null;

        const assignedRoles = await grantDefaultRolesToAdminUser(adminUser);
        const userRoles = await findUserPermissions(
          ["personIdentifier", "email"],
          [credentials.username, credentials.email || ""]
        );

        if (process.env.ASMS_API_BASE_URL)
          persistUserLogin(credentials.username)
          .catch(error => {
                  // Log the error to a system like Sentry, CloudWatch, etc.
                  console.error("Failed to write the login information to ASMS:", error);
                  // The error is now contained and will not crash the process.
                });	

        user.databaseUser = adminUser;
        user.userRoles = userRoles;
        return user;
      },
    }),
    CredentialsProvider({
          id: 'saml',
          name: 'SAML',
          credentials: {},
          /*credentials: {
            samlResponse: { label: "SAML Response", type: "text" },
            email: { label: "Email", type: "text" },
            csrfToken: { label: "CSRF Token", type: "text" }
          },*/
          async authorize(credentials,req) {
            console.log('SAML authorize called - headers cookie exists:', !!req.headers?.cookie);
            console.log('coming to authorize method to validate the user****');
           try
           { 
            const cookieHeader = req.headers?.cookie;
            console.log('SAML cookieHeader length:', cookieHeader?.length);
            if (!cookieHeader) return null;
          /* const bridgeCookie = cookieHeader
                                          .split(';')
                                          .find(c => c.trim().startsWith('saml_bridge='))
                                          ?.split('=')[1];*/

            const bridgeCookie = cookieHeader
                                          .split('; ')
                                          .find(row => row.startsWith('saml_bridge='))
                                          ?.replace('saml_bridge=', '');                              
            console.log('SAML bridgeCookie found:', !!bridgeCookie);
            if (!bridgeCookie) return null;
            const samlUser = JSON.parse(decrypt(decodeURIComponent(bridgeCookie)));
            console.log("samlUser in authorize method read from cookie:", samlUser?.personIdentifier);
            // Only an explicit WCM classification may reach the CWID path below; a bridge cookie
            // without `kind` (minted before this change, 60 s TTL) is treated as refused.
            if (samlUser?.kind === 'cornell') {
                const partnerUser = await findOrProvisionPartnerUser(samlUser.personIdentifier, samlUser.email, samlUser.firstName, samlUser.lastName);
                console.warn(JSON.stringify({ event: partnerUser ? 'partner_login' : 'partner_login_refused', key: samlUser.personIdentifier }));
                return partnerUser || null;
            }
            if (samlUser?.kind !== 'wcm') {
                console.warn(JSON.stringify({ event: 'saml_login_refused', reason: samlUser?.reason || 'unclassified' }));
                return null;
            }
            const samlUserEmail = samlUser?.email;
            const cwid = samlUser?.personIdentifier;
            const firstName = samlUser?.firstName;
            const lastName = samlUser?.lastName;
            console.log('SAML extracted data - email:', !!samlUserEmail, 'cwid:', !!cwid, 'firstName:', !!firstName, 'lastName:', !!lastName);
            
            // Perform your DB calls/checks here as planned
            if(samlUserEmail){
                       console.log('SAML processing with email path');
                       // find an adminUser with email and if exists then assign default role(REPORTER_ALL) and selected roles from configuration  
                           const adminUser =  await findOrcreateAdminUser(cwid,samlUserEmail,firstName,lastName)
                           console.log('SAML adminUser created (email path):', !!adminUser);
                           await sleep(100)
                          if(adminUser){
                                console.log('SAML adminUser exists, returning user');
                                if(cwid && reciterConfig.asms.asmsApiBaseUrl && reciterConfig.asms.userTrackingAPI 
                                            && reciterConfig.asms.userTrackingAPIAuthorization)
                                    persistUserLogin(cwid);	
                                if(adminUser)
                                    return adminUser;
                             }
                         else if(cwid)
                         {
                               console.log('SAML processing with cwid fallback');
                               const adminUser =  await findOrcreateAdminUser(cwid,samlUserEmail,firstName,lastName)
                               console.log('SAML adminUser created (cwid fallback):', !!adminUser);
                               if(reciterConfig.asms.asmsApiBaseUrl && reciterConfig.asms.userTrackingAPI 
                                        && reciterConfig.asms.userTrackingAPIAuthorization)
                                    persistUserLogin(cwid);	
                               if(adminUser)
                               {
                                    return adminUser;
                               }
                         }
                         
                    }
                    else if(cwid){
                           console.log('SAML processing with cwid only path');
                           const adminUser = await findOrcreateAdminUser(cwid,samlUserEmail,firstName,lastName)
                           console.log('SAML adminUser created (cwid only):', !!adminUser);
                           if(reciterConfig.asms.asmsApiBaseUrl && reciterConfig.asms.userTrackingAPI 
                                    && reciterConfig.asms.userTrackingAPIAuthorization)
                                persistUserLogin(cwid);	
                           if(adminUser)
                           {
                            console.log('finalAdminUser from CWID else if:', adminUser?.personIdentifier);
                                   return adminUser;
 
                           }
                    }
                    console.log('SAML returning access denied object');
                    return { cwid, has_access: false };
                } catch (error) {
                    console.log('SAML authorize error:', error.message);
                    return null;
                }
       return null;
      },
          
    }),



  ],

  callbacks: {
    async jwt({ token, user, trigger, session }) {
      console.log('JWT callback - user exists:', !!user, 'token exists:', !!token);
      if (user) console.log("JWT callback: new login for", user.email);
       else console.log("JWT callback: existing token for", token?.username);

      if (user) {
        token.user = user;
        // Canonical CWID (trimmed, lowercase): an admin_users row still keyed `Abl9002` must not
        // put the mixed case into every write this session makes. The email fallback is left as is.
        token.username = canonicalCwid(user.databaseUser?.personIdentifier || user.personIdentifier) || user.email;
        token.email = user.email || '';
        token.databaseUser = user.databaseUser || null;
        token.userRoles = user.userRoles || [];

        // Read the three columns from the user's own admin_users row (already fetched by
        // findOrcreateAdminUser above), NOT from a role row: they are per-user values, and a
        // user with zero resolved roles (or a proxy grant and nothing else) would otherwise
        // lose their scope/proxy data at login even though the DB has it.
        const dbUser = (user.databaseUser && typeof user.databaseUser.get === 'function')
          ? user.databaseUser.get({ plain: true })
          : (user.databaseUser || {});
        token.scopeData = JSON.stringify({
          personTypes: parseJsonColumn(dbUser.scope_person_types),
          orgUnits: parseJsonColumn(dbUser.scope_org_units),
          institutions: parseJsonColumn(dbUser.scope_institutions),
        });
        token.proxyPersonIds = JSON.stringify(parseJsonColumn(dbUser.proxy_person_ids) || []);
        // The session is a cookie: keep ONE copy of these columns (scopeData/proxyPersonIds above).
        // The row also rode along in token.user, token.user.databaseUser and token.databaseUser,
        // so a 111-cwid proxy grant (est4003) made an 8.6 KB cookie and the proxy in front
        // answered "400 Request Header Or Cookie Too Large".
        // ponytail: one copy still grows with the list; past ~500 proxies, read it server-side instead.
        token.databaseUser = user.databaseUser ? stripScopeColumns(dbUser) : null;
        token.user = stripScopeColumns(user);

        // SAML logins return the admin_users row (nameFirst/nameLast), not firstName/lastName,
        // so fall back to the row already in hand -- no extra query. CWID last.
        token.name = [user.firstName || dbUser.nameFirst || user.nameFirst, user.lastName || dbUser.nameLast || user.nameLast]
          .filter(Boolean).join(' ').trim() || token.username;
        token.picture = user.image || user.databaseUser?.profilePicture;

        // The real human, immutable for the token's life -- the "View as" overlay below only
        // ever swaps username/databaseUser/userRoles/scopeData/proxyPersonIds/name/user;
        // token.actor is never touched by it, so audit writes (curatedBy, feedbacklog userID)
        // always resolve to the person who is actually signed in.
        token.actor = {
          userID: dbUser.userID,
          personIdentifier: token.username,
          name: token.name,
        };
        console.log('JWT callback - final token created with username:', token.username);
      }

      // Expiry sweep: a stale overlay (TTL elapsed) is dropped from the token the next time
      // it is decoded, regardless of whether this request is a session update.
      if (token.viewAs && !viewAsActive(token)) {
        console.warn(JSON.stringify({ event: 'view_as_ended', reason: 'expired', actor: token.actor?.personIdentifier, target: token.viewAs.targetCwid, startedAt: token.viewAs.startedAt }));
        delete token.viewAs;
      }

      // Start/stop transport: the client's update({ viewAs: ... }) call round-trips here as
      // trigger === 'update' with the payload on `session`. No new cookie, no separate
      // start/stop route -- NextAuth re-signs and re-sets the session cookie for us.
      if (trigger === 'update' && session && Object.prototype.hasOwnProperty.call(session, 'viewAs')) {
        if (session.viewAs === null) {
          if (token.viewAs) {
            console.warn(JSON.stringify({ event: 'view_as_ended', actor: token.actor?.personIdentifier, target: token.viewAs.targetCwid, startedAt: token.viewAs.startedAt }));
            delete token.viewAs;
          }
        } else {
          const cwid = canonicalCwid(session.viewAs);
          const realRoles = parseJsonColumn(token.userRoles) || [];
          const canStart = getCapabilities(realRoles).canManageUsers === true;

          let refuseReason = null;
          if (!cwid || cwid.length > 64) refuseReason = 'invalid_cwid';
          else if (!canStart) refuseReason = 'not_superuser';
          else if (cwid === canonicalCwid(token.actor?.personIdentifier || token.username)) refuseReason = 'self';

          if (refuseReason) {
            console.warn(JSON.stringify({ event: 'view_as_refused', actor: token.actor?.personIdentifier, target: cwid, reason: refuseReason }));
          } else {
            const result = await resolveViewAsTarget(cwid);
            if (!result.ok) {
              console.warn(JSON.stringify({ event: 'view_as_refused', actor: token.actor?.personIdentifier, target: cwid, reason: result.reason }));
            } else {
              token.viewAs = {
                targetCwid: canonicalCwid(result.target.personIdentifier),
                startedAt: nowSeconds(),
                name: result.target.name,
                databaseUser: result.target.databaseUser,
                userRoles: result.target.userRoles,
              };
              console.warn(JSON.stringify({ event: 'view_as_started', actor: token.actor?.personIdentifier, target: token.viewAs.targetCwid, startedAt: token.viewAs.startedAt }));
            }
          }
        }
        // Any other key on `session` is ignored -- nothing else may be updated from the client.
      }

      return token;
    },

    async session({ session, token }) {
      console.log('Session callback - token username:', token?.username, 'userRoles length:', token?.userRoles?.length);

      const eff = effectiveToken(token);
      session.data = eff;
      session.user = eff.user;
      session.viewAs = viewAsSummary(token);
      session.actor = token.actor || null;
      const realRoles = parseJsonColumn(token.userRoles) || [];
      session.canViewAs = getCapabilities(realRoles).canManageUsers === true;

      console.log('Session callback - final session created for user:', session.user?.personIdentifier);

      return session;
    },
  },

  session: {
    strategy: 'jwt',
  },
 
  secret: process.env.NEXTAUTH_SECRET,
};
export default NextAuth(authOptions);
//export default authHandler;

