#!/usr/bin/env node
/**
 * @file `ai-cockpit user` CLI: add, list, role, disable.
 * @author Caglar Ulkuderner
 */

const { createUser, findUserByEmail, updateUser, listUsers } = require("../server/lib/users");

const ROLES = ["admin", "lead", "member", "viewer"];
const USAGE =
  "Kullanım: ai-cockpit user add <eposta> [--role admin|lead|member|viewer] | list | role <eposta> <rol> | disable <eposta>";

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
const checkRole = (r) => ROLES.includes(r) || fail(`Geçersiz rol: ${r} (${ROLES.join("|")})`);
const need = (email) => findUserByEmail(email) || fail(`Kullanıcı bulunamadı: ${email}`);

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "add") {
  const i = args.indexOf("--role");
  const role = i >= 0 ? args[i + 1] : "member";
  // The email is the first argument that is neither a flag nor the --role value.
  const email = args.find((a, j) => !a.startsWith("--") && (i < 0 || j !== i + 1));
  if (!email || !email.includes("@")) fail(`Geçerli bir e-posta adresi gerekli.\n${USAGE}`);
  checkRole(role);
  if (findUserByEmail(email)) fail(`Kullanıcı zaten var: ${email}`);
  const u = createUser({ email, role });
  console.log(`Eklendi: ${u.email} (${u.role})`);
} else if (cmd === "list") {
  for (const u of listUsers())
    console.log(`${u.email}\t${u.role}\t${u.active ? "active" : "disabled"}`);
} else if (cmd === "role" && args[0] && args[1]) {
  checkRole(args[1]);
  updateUser(need(args[0]).id, { role: args[1] });
  console.log(`Güncellendi: ${args[0]} -> ${args[1]}`);
} else if (cmd === "disable" && args[0]) {
  updateUser(need(args[0]).id, { active: 0 });
  console.log(`Devre dışı: ${args[0]}`);
} else {
  fail(USAGE);
}
