// One-time Zapstore claim and first publish.
// Uses KEY_PEM, CERT_PEM, and SIGN_WITH from the environment.
// Prints only public listing data.
package main

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"os"
	"strings"

	"github.com/nbd-wtf/go-nostr"
	"github.com/nbd-wtf/go-nostr/nip19"
	zsp "github.com/zapstore/zsp/v2"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "zapstore claim failed: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	root := os.Getenv("GITHUB_WORKSPACE")
	if root == "" {
		var err error
		root, err = os.Getwd()
		if err != nil {
			return err
		}
	}
	if err := os.Chdir(root); err != nil {
		return err
	}

	signerPub, err := nostrPubKey(os.Getenv("SIGN_WITH"))
	if err != nil {
		return err
	}
	proof, err := loadProofSigner(os.Getenv("KEY_PEM"), os.Getenv("CERT_PEM"), signerPub)
	if err != nil {
		return err
	}

	ctx := context.Background()
	cfg, err := zsp.LoadConfig("zapstore.yaml")
	if err != nil {
		return fmt.Errorf("load zapstore.yaml: %w", err)
	}

	candidates, err := zsp.Fetch(ctx, cfg.Fetch, zsp.FetchOptions{SkipHTTPCache: true})
	if err != nil {
		return fmt.Errorf("fetch APK: %w", err)
	}
	defer closeAPKs(candidates)
	if len(candidates) == 0 {
		return fmt.Errorf("no verified APK found")
	}
	if len(candidates) > 1 {
		return fmt.Errorf("several APKs matched; narrow zapstore.yaml match")
	}
	apk := candidates[0]
	if apk.CertificateHash != "" && apk.CertificateHash != proof.certHash {
		return fmt.Errorf("keystore certificate does not match the release APK")
	}

	result, err := zsp.Publish(ctx, cfg.Publish, apk, zsp.PublishOptions{
		ProofSigner: proof,
	})
	if err != nil {
		return err
	}

	fmt.Printf("status: %s\n", result.Status)
	fmt.Printf("app_id: %s\n", result.AppID)
	fmt.Printf("release: %s\n", result.ID)
	fmt.Printf("certificate_hash: %s\n", result.CertificateHash)
	fmt.Printf("signer: %s\n", result.Signer)
	return nil
}

type pemProofSigner struct {
	privateKey crypto.PrivateKey
	certHash   string
	publicKey  string
}

func (s pemProofSigner) SignProof(_ context.Context, createdAt, expiry int64) (zsp.ProofSignature, error) {
	message := fmt.Sprintf(
		"Verifying at %d until %d that I control the following Nostr public key: %s",
		createdAt,
		expiry,
		s.publicKey,
	)
	sum := sha256.Sum256([]byte(message))

	var (
		signature []byte
		err       error
	)
	switch key := s.privateKey.(type) {
	case *ecdsa.PrivateKey:
		signature, err = ecdsa.SignASN1(rand.Reader, key, sum[:])
	case *rsa.PrivateKey:
		signature, err = rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
	default:
		return zsp.ProofSignature{}, fmt.Errorf("unsupported key type %T", s.privateKey)
	}
	if err != nil {
		return zsp.ProofSignature{}, err
	}
	return zsp.ProofSignature{
		PublicKey:       s.publicKey,
		CertificateHash: s.certHash,
		Signature:       signature,
	}, nil
}

func loadProofSigner(keyPath, certPath, publicKey string) (pemProofSigner, error) {
	if keyPath == "" || certPath == "" {
		return pemProofSigner{}, fmt.Errorf("KEY_PEM and CERT_PEM are required")
	}
	cert, err := readCertificate(certPath)
	if err != nil {
		return pemProofSigner{}, err
	}
	key, err := readPrivateKey(keyPath)
	if err != nil {
		return pemProofSigner{}, err
	}
	sum := sha256.Sum256(cert.Raw)
	return pemProofSigner{
		privateKey: key,
		certHash:   hex.EncodeToString(sum[:]),
		publicKey:  publicKey,
	}, nil
}

func readCertificate(path string) (*x509.Certificate, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read certificate: %w", err)
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, fmt.Errorf("certificate PEM is invalid")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse certificate: %w", err)
	}
	return cert, nil
}

func readPrivateKey(path string) (crypto.PrivateKey, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read private key: %w", err)
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, fmt.Errorf("private key PEM is invalid")
	}
	if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	if key, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	return nil, fmt.Errorf("unsupported private key PEM")
}

func nostrPubKey(signWith string) (string, error) {
	signWith = strings.TrimSpace(signWith)
	if signWith == "" {
		return "", fmt.Errorf("SIGN_WITH is empty")
	}
	if strings.HasPrefix(signWith, "bunker://") {
		return "", fmt.Errorf("this claim workflow needs SIGN_WITH as nsec1")
	}
	prefix, value, err := nip19.Decode(signWith)
	if err != nil || prefix != "nsec" {
		return "", fmt.Errorf("SIGN_WITH must be nsec1")
	}
	secret, ok := value.(string)
	if !ok {
		return "", fmt.Errorf("SIGN_WITH must be nsec1")
	}
	pub, err := nostr.GetPublicKey(secret)
	if err != nil {
		return "", fmt.Errorf("derive public key: %w", err)
	}
	return pub, nil
}

func closeAPKs(apks []*zsp.APK) {
	for _, apk := range apks {
		_ = apk.Close()
	}
}
