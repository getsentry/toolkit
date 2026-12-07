# Runs the `sentry` Homebrew formula's `install` with stand-ins for the
# Homebrew API it uses, enough for Linux x64, and prints whether it added the
# `sentry-cli` shim. `bin.install` stands in for moving the downloaded binary
# into the keg. See brew-formula.test.mjs.
require "pathname"
module OS
  def self.mac? = false
  def self.linux? = true
end
module Hardware
  module CPU
    def self.arm? = false
    def self.intel? = true
    def self.is_64_bit? = true
  end
end
class Pathname
  def install(_) = (mkpath; (self/"sentry").write(""))
  def install_symlink(links) = links.each { |from, to| (self/to).make_symlink(from) }
end
class Formula
  def self.method_missing(*) = nil
  def self.respond_to_missing?(*) = true
  def self.test(*) = nil
  def name = "sentry"
  def bin = Pathname(ENV.fetch("KEG"))/"bin"
  def chmod(*) = nil
  def generate_completions_from_executable(*) = nil
end
HOMEBREW_PREFIX = Pathname(ENV.fetch("PREFIX"))
HOMEBREW_CELLAR = HOMEBREW_PREFIX/"Cellar"
ORIGINAL_PATHS = ENV.fetch("USER_PATH").split(":").map { |p| Pathname(p) }
load ENV.fetch("FORMULA")
formula = Sentry.new
formula.install
print (formula.bin/"sentry-cli").symlink? ? "shim" : "no shim"
