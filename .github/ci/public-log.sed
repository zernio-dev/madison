# For the output of wrangler and of hyperdrive.mjs in cloud-deploy.yml (sed -u -E -f): the log of a public repository is public.
# It takes out what is no status word and no count: the account's name in a workers.dev address, and the ids of the account's parts.
s#[A-Za-z0-9.-]+\.workers\.dev#(a workers.dev address)#g
s#[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}#(id)#g
s#[0-9a-f]{32,}#(id)#g
# When the token is refused, wrangler says whose it is: an email address or the account's name, and a table with the accounts (its lines hold an id).
s#associated with the (email|account) .*#associated with the \1 (hidden)#
s#Membership roles in ".*"#Membership roles in (hidden)#
s#^.*│.*\(id\).*│.*$#(a line of a table)#
# The last part is letters only: name@1.2.3 is a package, which an error must show.
s#[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}#(an email address)#g
