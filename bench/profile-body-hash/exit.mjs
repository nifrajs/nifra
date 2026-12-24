// process.exit (not the signal default) so --cpu-prof gets written.
process.on("SIGTERM", () => {
  const u = process.cpuUsage()
  console.log("CPUUS", u.user + u.system)
  process.exit(0)
})
