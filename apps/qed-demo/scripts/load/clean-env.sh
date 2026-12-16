# Sourced by stack.sh and run.sh: CLEAN is the command prefix every child the load scripts start goes through, so that it starts WITHOUT any key
# variable (everything server/key-config.ts reads) and any adapter credential it might have inherited from the caller.
CLEAN=(env -u QED_KEK -u QED_KEY_DIR -u QED_KEY_FILE -u QED_KEYRING -u QED_MIGRATION_KEYRING -u QED_MIGRATION_COPY_DIR)
while IFS= read -r v; do CLEAN+=(-u "$v"); done < <(env | sed -n 's/^\(QED_ADAPTER_[A-Za-z0-9_]*\)=.*/\1/p')
